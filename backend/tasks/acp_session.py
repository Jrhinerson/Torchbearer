"""ACP v1 transport for the official Antigravity CLI."""

from .adapters import RunnerFailure, _normalize_tool, preflight
from .session_runtime import JsonChannel, LiveTurn, save_provider_ref, session_prompt


def acp_permission(live, channel, message):
    params = message.get("params") or {}
    tool = params.get("toolCall") or {}
    options = [
        {"id": option["optionId"], "label": option["name"]}
        for option in params.get("options") or []
        if option.get("kind") in {"allow_once", "reject_once"}
        and isinstance(option.get("optionId"), str)
        and isinstance(option.get("name"), str)
    ]

    def respond(outcome):
        channel.send({"jsonrpc": "2.0", "id": message["id"], "result": {"outcome": outcome}})

    if live.turn.run.execution_settings.get("effective_sandbox") == "workspace-write" and live.ask(
        "permission",
        "Approve this tool?",
        str(tool.get("title") or "The agent requested permission to use a tool."),
        [{"id": "decision", "label": "Permission", "options": options}]
        if len(options) >= 2
        else [],
        lambda answers: respond({"outcome": "selected", "optionId": answers["decision"]}),
    ):
        return
    respond({"outcome": "cancelled"})


def execute_acp(turn, pool):
    live = LiveTurn(turn)
    session = pool.prepare(turn)
    channel = pool.take(session)
    resumed = bool(session.provider_ref)

    def handle(message):
        if not message:
            return
        method = message.get("method")
        params = message.get("params") or {}
        if params.get("sessionId") not in (None, session.provider_ref):
            return
        if method == "session/request_permission" and "id" in message:
            acp_permission(live, channel, message)
        elif method and "id" in message:
            channel.send(
                {
                    "jsonrpc": "2.0",
                    "id": message["id"],
                    "error": {"code": -32601, "message": "This client capability is unavailable."},
                }
            )
        elif method == "session/update":
            update = params.get("update") or {}
            category = update.get("sessionUpdate")
            if category == "agent_message_chunk":
                live.reply((update.get("content") or {}).get("text"), append=True)
            elif category in {"tool_call", "tool_call_update"}:
                identifier = update.get("toolCallId")
                kind, label, target = _normalize_tool(update.get("kind") or update.get("title"))
                status = update.get("status")
                if status in {"completed", "failed"}:
                    live.events._finish_activity(
                        identifier,
                        "complete" if status == "completed" else "failed",
                        kind,
                        label,
                        target,
                    )
                elif category == "tool_call":
                    live.events._start_activity(identifier, kind, label, target)
            elif category == "plan":
                for index, item in enumerate((update.get("entries") or [])[:30]):
                    identifier = f"acp-plan-{index}"
                    title = str(item.get("content") or "Plan item")
                    if item.get("status") == "completed":
                        live.events._finish_activity(identifier, "complete", "tool", "Plan", title)
                    else:
                        live.events._start_activity(identifier, "tool", "Plan", title)

    try:
        if channel is None:
            command, version = preflight(turn.run.agent)
            turn.on_started(f"Antigravity ACP {version}")
            channel = JsonChannel([*command, "acp"], turn.workspace)
            result = live.rpc(
                channel,
                "initialize",
                {
                    "protocolVersion": 1,
                    "clientInfo": {"name": "torchbearer", "version": "1"},
                    "clientCapabilities": {},
                },
            )
            if result.get("protocolVersion") != 1:
                raise RunnerFailure(
                    "The agent did not negotiate a supported ACP version.", "blocked"
                )
            server = {"cwd": str(turn.workspace), "mcpServers": []}
            if resumed:
                live.rpc(
                    channel, "session/resume", {**server, "sessionId": session.provider_ref}, handle
                )
            else:
                opened = live.rpc(channel, "session/new", server, handle)
                save_provider_ref(session, opened.get("sessionId"))
            # Reassert permissions when a stored provider conversation is reopened.
            mode = (
                "default"
                if turn.run.execution_settings.get("effective_sandbox") == "workspace-write"
                else "plan"
            )
            live.rpc(
                channel,
                "session/set_mode",
                {
                    "sessionId": session.provider_ref,
                    "modeId": mode,
                },
                handle,
            )
        else:
            turn.on_started("Antigravity ACP")
        finished = live.rpc(
            channel,
            "session/prompt",
            {
                "sessionId": session.provider_ref,
                "prompt": [{"type": "text", "text": session_prompt(turn, resumed)}, *turn.images],
            },
            handle,
        )
        if finished.get("stopReason") != "end_turn":
            raise RunnerFailure(
                f"Antigravity stopped with status {finished.get('stopReason', 'unknown')}."
            )
        report = live.text_result(live.text)
        pool.keep(session, channel)
        channel = None
        return report
    except RunnerFailure as error:
        if channel and session.provider_ref and error.state in {"cancelled", "interrupted"}:
            try:
                channel.send(
                    {
                        "jsonrpc": "2.0",
                        "method": "session/cancel",
                        "params": {"sessionId": session.provider_ref},
                    }
                )
            except RunnerFailure:
                pass
        raise
    finally:
        live.flush(force=True)
        if channel:
            channel.close()
