"""ACP v1 transport for the official Antigravity CLI."""

import re

from django.db import transaction
from django.db.models import F

from .adapters import RunnerFailure, _normalize_tool, preflight
from .conversation_events import publish
from .models import AgentRun, Task
from .results import profiled
from .session_runtime import JsonChannel, LiveTurn, save_provider_ref, session_prompt


@transaction.atomic
def remember_commands(run, commands):
    if not isinstance(commands, list):
        return
    entries = [
        {"name": command["name"], "description": str(command.get("description") or "")[:240]}
        for command in commands[:24]
        if isinstance(command, dict)
        and isinstance(command.get("name"), str)
        and re.fullmatch(r"[A-Za-z][\w:-]{0,47}", command["name"])
    ]
    if run.input_context.get("provider_commands") != entries:
        run.input_context["provider_commands"] = entries
        AgentRun.objects.filter(pk=run.pk).update(input_context=run.input_context)
        Task.objects.filter(pk=run.task_id).update(revision=F("revision") + 1)
        publish(run, "state")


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
    previous = turn.run.task.runs.filter(session=session, sequence__lt=turn.run.sequence).first()
    known_commands = (previous.input_context.get("provider_commands") or []) if previous else []
    if known_commands:
        remember_commands(turn.run, known_commands)

    def handle(message):
        if not message:
            return
        method = message.get("method")
        params = message.get("params") or {}
        if session.provider_ref and params.get("sessionId") not in (None, session.provider_ref):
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
            elif category == "available_commands_update":
                remember_commands(turn.run, update.get("availableCommands") or [])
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
        feedback = turn.run.feedback.strip()
        name = feedback.partition(" ")[0].removeprefix("/")
        is_command = feedback.startswith("/") and any(
            command["name"] == name
            for command in turn.run.input_context.get("provider_commands", [])
        )
        prompt = feedback if is_command else session_prompt(turn, resumed)
        finished = live.rpc(
            channel,
            "session/prompt",
            {
                "sessionId": session.provider_ref,
                "prompt": [{"type": "text", "text": prompt}, *turn.images],
            },
            handle,
        )
        if finished.get("stopReason") != "end_turn":
            raise RunnerFailure(
                f"Antigravity stopped with status {finished.get('stopReason', 'unknown')}."
            )
        if is_command:
            # An out-of-band command may produce prose. It never approves a workflow stage.
            report = {
                "outcome": "blocked",
                "summary": f"Command /{name} completed",
                "details": live.text[:60000] or "Send a message to continue the workflow stage.",
                "tests": [],
            }
            if profiled(turn.workflow):
                report.update(workflow_steps=[], artifacts={"decision": None})
            report = live.result(report)
        else:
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
