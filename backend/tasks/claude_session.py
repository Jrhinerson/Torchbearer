"""Connect the Anthropic Agent SDK to the app's session and process lifecycle."""

import json
import sys
from pathlib import Path

from .adapters import RunnerFailure
from .run_usage import RunUsage
from .session_runtime import JsonChannel, LiveTurn, save_provider_ref, session_prompt


def execute_claude(turn, pool):
    live = LiveTurn(turn)
    usage = RunUsage("claude")
    session = pool.prepare(turn)
    selected = turn.run.execution_settings
    tools = ["Read", "Grep", "Glob", "AskUserQuestion"]
    if selected.get("effective_sandbox") == "workspace-write":
        tools += ["Edit", "Write", "Bash"]
    options = {
        "cwd": str(turn.workspace),
        "tools": tools,
        "allowed_tools": ["Read", "Grep", "Glob"],
        "permission_mode": "default",
        "include_partial_messages": True,
        "setting_sources": [],
        "output_format": {"type": "json_schema", "schema": turn.run.input_context["result_schema"]},
    }
    if session.provider_ref:
        options["resume"] = session.provider_ref
    if model := selected.get("model"):
        options["model"] = model
    if (effort := selected.get("thinking")) and effort != "default":
        options["effort"] = effort
    bridge = Path(__file__).with_name("claude_bridge.py")
    channel = JsonChannel([sys.executable, str(bridge)], turn.workspace)
    turn.on_started("Claude Agent SDK")
    completed = False
    try:
        channel.send(
            {"prompt": session_prompt(turn, bool(session.provider_ref)), "options": options}
        )
        while True:
            message = live.receive(channel)
            kind = message.get("type")
            if kind == "error":
                raise RunnerFailure(str(message.get("message") or "The Claude SDK failed."))
            if kind == "session":
                if reference := message.get("reference"):
                    save_provider_ref(session, reference)
            elif kind == "delta":
                event = message.get("event") or {}
                delta = event.get("delta") or {}
                if event.get("type") == "content_block_delta" and delta.get("type") == "text_delta":
                    live.reply(delta.get("text"), append=True)
            elif kind == "request":
                identifier = message.get("id")

                def respond(answers, ref=identifier):
                    channel.send({"type": "response", "id": ref, "answers": answers})

                fields = message.get("fields") or []
                if not live.ask(
                    message["kind"], message["title"], message["detail"], fields, respond
                ):
                    respond({})
            else:
                usage.feed(live.events.feed(json.dumps(message)))
                if kind == "result":
                    if live.events.failure:
                        raise RunnerFailure(
                            live.events.failure, "blocked" if live.events.denied else "failed"
                        )
                    if reference := message.get("session_id"):
                        save_provider_ref(session, reference)
                    completed = True
                    return live.result(live.events.result)
    finally:
        live.flush(force=True)
        turn.on_usage(usage.snapshot(complete=completed))
        channel.close()
