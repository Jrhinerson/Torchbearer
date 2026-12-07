"""Use Pi's native RPC commands for interactive, resumable task turns."""

import json
import time
from pathlib import Path

from django.conf import settings

from .adapters import RunnerFailure, preflight
from .conversation_inputs import finish_steer, take_steer
from .run_usage import RunUsage
from .session_runtime import JsonChannel, LiveTurn, save_provider_ref, session_prompt


def pi_launch(turn, session):
    command, version = preflight("pi")
    directory = (settings.DATA_DIR / "agent-sessions" / "pi" / str(session.pk)).resolve()
    directory.mkdir(parents=True, exist_ok=True)
    selected = turn.run.execution_settings
    tools = "read,grep,find,ls"
    if selected.get("effective_sandbox") == "workspace-write":
        tools += ",edit,write,bash"
    args = ["--mode", "rpc", "--session-dir", str(directory), "--no-extensions", "--tools", tools]
    if session.provider_ref:
        path = Path(session.provider_ref).resolve()
        if not path.is_relative_to(directory) or not path.is_file():
            raise RunnerFailure(
                "The saved Pi conversation is missing. Retry in a fresh session.", "blocked"
            )
        args += ["--session", str(path)]
    if model := selected.get("model"):
        provider, separator, model_id = model.partition("/")
        if separator:
            args += ["--provider", provider, "--model", model_id]
        else:
            args += ["--model", model]
    if (thinking := selected.get("thinking")) and thinking != "default":
        args += ["--thinking", thinking]
    turn.on_started(f"Pi RPC {version}")
    return JsonChannel([*command, *args], turn.workspace)


def execute_pi(turn, pool):
    live = LiveTurn(turn)
    usage = RunUsage("pi")
    session = pool.prepare(turn)
    channel = pool.take(session)
    resumed = bool(session.provider_ref)
    complete = False
    steering = {}
    last_steer = 0
    started = False

    def send(command, **fields):
        channel.sequence += 1
        identifier = str(channel.sequence)
        channel.send({"id": identifier, "type": command, **fields})
        return identifier

    def handle(message):
        nonlocal complete, last_steer
        now = time.monotonic()
        if started and not complete and not steering and now - last_steer >= 0.2:
            last_steer = now
            if follow_up := take_steer(turn.run):
                steering[send("steer", message=follow_up.text)] = follow_up
        if not message:
            return
        kind = message.get("type")
        if kind == "response":
            if follow_up := steering.pop(message.get("id"), None):
                finish_steer(
                    follow_up,
                    str(message.get("error") or "Pi declined the steer.")
                    if not message.get("success")
                    else "",
                )
            return
        if kind == "message_update":
            update = message.get("assistantMessageEvent") or {}
            if update.get("type") == "text_delta":
                live.reply(update.get("delta"), append=True)
        usage.feed(live.events.feed(json.dumps(message)))
        if kind == "message_end" and live.events.result:
            live.reply(live.events.result)
        if kind == "agent_end" or (kind == "agent_settled" and live.events.result):
            complete = True

    def command(name, **fields):
        identifier = send(name, **fields)
        while True:
            message = live.receive(channel, handle)
            if message.get("id") == identifier and message.get("type") == "response":
                if not message.get("success"):
                    raise RunnerFailure(str(message.get("error") or f"Pi refused {name}.")[:2000])
                return message.get("data") or {}
            handle(message)

    try:
        if channel is None:
            channel = pi_launch(turn, session)
        else:
            turn.on_started("Pi RPC")
        # Pi can emit answer events before it sends the prompt acknowledgement.
        command("prompt", message=session_prompt(turn, resumed), images=turn.images)
        started = True
        while not complete:
            handle(live.receive(channel, handle))
        if live.events.failure:
            raise RunnerFailure(live.events.failure)
        report = live.text_result(live.events.result)
        started = False
        state = command("get_state")
        if path := state.get("sessionFile"):
            root = (settings.DATA_DIR / "agent-sessions" / "pi" / str(session.pk)).resolve()
            if not Path(path).resolve().is_relative_to(root):
                raise RunnerFailure(
                    "Pi reported a session outside Torchbearer's session directory."
                )
            save_provider_ref(session, path)
            pool.keep(session, channel)
            channel = None
        return report
    except RunnerFailure as error:
        if channel and error.state in {"cancelled", "interrupted"}:
            try:
                send("abort")
            except RunnerFailure:
                pass
        raise
    finally:
        live.flush(force=True)
        turn.on_usage(usage.snapshot(complete=complete and not live.events.failure))
        if channel:
            channel.close()
