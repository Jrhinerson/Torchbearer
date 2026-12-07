"""Interactive Codex App Server turns over JSON-RPC."""

import time

from .adapters import RunnerFailure, preflight
from .conversation_inputs import finish_steer, take_steer
from .session_runtime import JsonChannel, LiveTurn, save_provider_ref, session_prompt

ITEM_TYPES = {
    "agentMessage": "agent_message",
    "commandExecution": "command_execution",
    "fileChange": "file_change",
    "mcpToolCall": "mcp_tool_call",
    "webSearch": "web_search",
}


def sandbox_for(run):
    if run.execution_settings.get("effective_sandbox") == "workspace-write":
        return {"type": "workspaceWrite", "networkAccess": False}
    return {"type": "readOnly", "networkAccess": False}


def execute_codex(turn, pool):
    live = LiveTurn(turn)
    session = pool.prepare(turn)
    channel = pool.take(session)
    resumed = bool(session.provider_ref)
    turn_id = None
    final = None
    item_id = None
    result = None
    usage = None
    steering = {}
    last_steer_check = 0

    def handle(message):
        nonlocal final, item_id, result, turn_id, usage, last_steer_check
        now = time.monotonic()
        if turn_id and not steering and now - last_steer_check >= 0.2:
            last_steer_check = now
            if follow_up := take_steer(turn.run):
                command_id = channel.request(
                    "turn/steer",
                    {
                        "threadId": session.provider_ref,
                        "expectedTurnId": turn_id,
                        "input": [{"type": "text", "text": follow_up.text, "text_elements": []}],
                    },
                )
                steering[command_id] = follow_up
        if message is None:
            return
        method = message.get("method")
        params = message.get("params") or {}
        if not method and (follow_up := steering.pop(message.get("id"), None)):
            error = message.get("error") or {}
            finish_steer(
                follow_up,
                str(error.get("message") or "The turn could not be steered.") if error else "",
            )
            return
        if "id" in message and method:
            if method.endswith("/requestApproval") and method in {
                "item/commandExecution/requestApproval",
                "item/fileChange/requestApproval",
            }:
                channel.send(
                    {"jsonrpc": "2.0", "id": message["id"], "result": {"decision": "decline"}}
                )
            else:
                channel.send(
                    {
                        "jsonrpc": "2.0",
                        "id": message["id"],
                        "error": {
                            "code": -32601,
                            "message": "This request is unavailable in the current stage.",
                        },
                    }
                )
            return
        if params.get("threadId") not in (None, session.provider_ref):
            return
        if method == "turn/started" and not turn_id:
            turn_id = (params.get("turn") or {}).get("id")
        if params.get("turnId") not in (None, turn_id) and turn_id:
            return
        if method == "item/agentMessage/delta":
            current_item = params.get("itemId")
            live.reply(params.get("delta"), append=current_item == item_id)
            item_id = current_item
        elif method in {"item/started", "item/completed"}:
            item = params.get("item") or {}
            item_type = ITEM_TYPES.get(item.get("type"))
            if item_type:
                live.events._feed_codex_item(
                    method.replace("/", "."),
                    {**item, "type": item_type, "exit_code": item.get("exitCode")},
                )
            if method == "item/completed" and item_type == "agent_message":
                result = item.get("text")
                live.reply(result)
        elif method == "thread/tokenUsage/updated":
            last = (params.get("tokenUsage") or {}).get("last") or {}
            metrics = {
                name: last[key]
                for name, key in (
                    ("input_tokens", "inputTokens"),
                    ("output_tokens", "outputTokens"),
                    ("cache_read_tokens", "cachedInputTokens"),
                )
                if type(last.get(key)) is int and last[key] >= 0
            }
            if metrics:
                usage = {**metrics, "models": [], "partial_metrics": list(metrics)}
        elif method == "turn/completed":
            completed = params.get("turn") or {}
            if completed.get("id") == turn_id and turn_id:
                final = completed

    try:
        if channel is None:
            command, version = preflight("codex")
            turn.on_started(f"Codex App Server {version}")
            channel = JsonChannel([*command, "app-server"], turn.workspace)
            live.rpc(
                channel,
                "initialize",
                {
                    "clientInfo": {
                        "name": "torchbearer",
                        "title": "Torchbearer",
                        "version": "1",
                    }
                },
            )
            channel.send({"jsonrpc": "2.0", "method": "initialized"})
            options = {
                "cwd": str(turn.workspace),
                "approvalPolicy": "never",
                "sandbox": (
                    "workspace-write"
                    if sandbox_for(turn.run)["type"] == "workspaceWrite"
                    else "read-only"
                ),
            }
            if model := turn.run.execution_settings.get("model"):
                options["model"] = model
            if resumed:
                thread = live.rpc(
                    channel, "thread/resume", {"threadId": session.provider_ref, **options}
                )
            else:
                thread = live.rpc(channel, "thread/start", options)
            save_provider_ref(session, (thread.get("thread") or {}).get("id"))
        else:
            turn.on_started("Codex App Server")

        args = {
            "threadId": session.provider_ref,
            "input": [{"type": "text", "text": session_prompt(turn, resumed), "text_elements": []}],
            "sandboxPolicy": sandbox_for(turn.run),
            "outputSchema": turn.run.input_context["result_schema"],
        }
        selected = turn.run.execution_settings
        if (effort := selected.get("thinking")) and effort != "default":
            args["effort"] = effort
        if (speed := selected.get("speed")) and speed != "default":
            args["serviceTier"] = "priority" if speed == "fast" else "default"
        opened = live.rpc(channel, "turn/start", args, handle)
        turn_id = (opened.get("turn") or {}).get("id")
        if not turn_id:
            raise RunnerFailure("Codex did not confirm the turn.")
        while final is None:
            handle(live.receive(channel))
        if final.get("status") != "completed":
            error = final.get("error") or {}
            raise RunnerFailure(str(error.get("message") or "Codex did not complete the turn."))
        report = live.result(result)
        pool.keep(session, channel)
        channel = None
        return report
    except RunnerFailure as error:
        if channel and turn_id and error.state in {"cancelled", "interrupted"}:
            try:
                channel.request(
                    "turn/interrupt", {"threadId": session.provider_ref, "turnId": turn_id}
                )
            except RunnerFailure:
                pass
        raise
    finally:
        live.flush(force=True)
        turn.on_usage(usage)
        if channel:
            channel.close()
