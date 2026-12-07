import json
import queue

import pytest

from . import acp_session, claude_session, opencode_session, pi_session
from .models import Task
from .worker import Worker
from .workflow import act

REPORT = {
    "outcome": "complete",
    "summary": "The provider returned an inspectable report.",
    "details": "Continue in the same workspace.",
    "tests": [],
}


class ClaudePeer:
    def __init__(self, command, cwd):
        self.incoming = queue.Queue()
        assert command[-1].endswith("claude_bridge.py")

    def send(self, request):
        options = request["options"]
        assert options["output_format"]["type"] == "json_schema"
        assert "Bash" not in options["tools"]
        for record in [
            {"type": "session", "reference": "sdk-session"},
            {"type": "result", "structured_output": REPORT, "session_id": "sdk-session"},
        ]:
            self.incoming.put((record, len(json.dumps(record))))

    def close(self):
        pass


@pytest.mark.django_db
def test_credential_config_selects_claude_sdk(repository, monkeypatch, tmp_path, settings):
    settings.DATA_DIR = tmp_path / "data"
    monkeypatch.setenv("TORCHBEARER_CLAUDE_TRANSPORT", "session")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "fixture-key")
    monkeypatch.setattr(claude_session, "JsonChannel", ClaudePeer)
    task = Task.objects.create(title="Claude plan", repository=repository, frontier_agent="claude")
    task.runs.create(sequence=1, stage="plan", agent="claude")
    worker = Worker()
    assert worker.run_once()
    run = task.runs.first()
    assert run.state == "succeeded", run.error
    assert run.result == REPORT
    assert run.session.provider_ref == "sdk-session"


class AcpPeer:
    alive = True

    def __init__(self, command, cwd):
        assert command[-1] == "acp"
        self.incoming = queue.Queue()
        self.sequence = 0
        self.mode = None

    def enqueue(self, message):
        self.incoming.put((message, len(json.dumps(message))))

    def request(self, method, params):
        self.sequence += 1
        result = {}
        if method == "initialize":
            result = {"protocolVersion": 1}
        elif method == "session/new":
            result = {"sessionId": "acp-session"}
        elif method == "session/set_mode":
            self.mode = params["modeId"]
        elif method == "session/prompt":
            assert self.mode == "plan"
            self.enqueue(
                {
                    "method": "session/update",
                    "params": {
                        "sessionId": "acp-session",
                        "update": {
                            "sessionUpdate": "available_commands_update",
                            "availableCommands": [
                                {"name": "context", "description": "Inspect the active context"}
                            ],
                        },
                    },
                }
            )
            text = (
                "Workspace context is current."
                if params["prompt"][0]["text"] == "/context"
                else json.dumps(REPORT)
            )
            self.enqueue(
                {
                    "method": "session/update",
                    "params": {
                        "sessionId": "acp-session",
                        "update": {
                            "sessionUpdate": "agent_message_chunk",
                            "content": {"type": "text", "text": text},
                        },
                    },
                }
            )
            result = {"stopReason": "end_turn"}
        self.enqueue({"id": self.sequence, "result": result})
        return self.sequence

    def close(self):
        self.alive = False


class OpenCodePeer:
    alive = True

    def __init__(self, command, cwd, version):
        self.version = version
        self.v2 = version.startswith("2")
        self.incoming = queue.Queue()

    def wait_ready(self, live):
        pass

    def request(self, method, path, data=None):
        if path == "/session":
            if self.v2:
                assert {"action": "*", "resource": "*", "effect": "deny"} in data["permissions"]
            else:
                assert {"permission": "*", "pattern": "*", "action": "deny"} in data["permission"]
            return {"id": "session-test"}
        if self.v2:
            assert path.endswith("/prompt")
            frames = [
                ("session.text.ended", {"id": "reply", "text": json.dumps(REPORT)}),
                ("session.execution.succeeded", {}),
            ]
        else:
            assert path.endswith("/prompt_async")
            frames = [
                ("message.updated", {"info": {"id": "reply", "role": "assistant"}}),
                (
                    "message.part.updated",
                    {
                        "part": {
                            "id": "reply-part",
                            "messageID": "reply",
                            "type": "text",
                            "text": json.dumps(REPORT),
                        }
                    },
                ),
                ("session.idle", {}),
            ]
        for event, payload in frames:
            message = {"type": event, "data": {"sessionID": "session-test", **payload}}
            self.incoming.put((message, len(json.dumps(message))))

    def close(self):
        self.alive = False


class PiPeer:
    alive = True

    def __init__(self, command, cwd):
        self.incoming = queue.Queue()
        self.sequence = 0
        assert command[command.index("--mode") + 1] == "rpc"
        assert command[command.index("--tools") + 1] == "read,grep,find,ls"

    def send(self, request):
        kind = request["type"]
        records = [{"type": "response", "command": kind, "id": request["id"], "success": True}]
        if kind == "prompt":
            records += [
                {
                    "type": "message_end",
                    "message": {
                        "role": "assistant",
                        "content": [
                            {"type": "text", "text": json.dumps(REPORT)},
                        ],
                    },
                },
                {"type": "agent_end"},
            ]
        for record in records:
            self.incoming.put((record, len(json.dumps(record))))

    def close(self):
        self.alive = False


@pytest.mark.django_db
def test_pi_rpc_produces_reviewable_report(repository, monkeypatch, tmp_path, settings):
    settings.DATA_DIR = tmp_path / "data"
    monkeypatch.setenv("TORCHBEARER_PI_TRANSPORT", "session")
    monkeypatch.setattr(pi_session, "JsonChannel", PiPeer)
    monkeypatch.setattr(pi_session, "preflight", lambda _: (["pi"], "0.80.6"))
    task = Task.objects.create(
        title="Local plan", repository=repository, routing_mode="local_only", frontier_agent=None
    )
    task.runs.create(sequence=1, stage="plan", agent="pi")
    worker = Worker()
    try:
        assert worker.run_once()
        run = task.runs.first()
        assert run.state == "succeeded", run.error
        assert run.result == REPORT
        assert run.review_fingerprint and run.session
    finally:
        worker.sessions.close()


@pytest.mark.django_db
@pytest.mark.parametrize(
    ("agent", "version"),
    [
        ("antigravity", "1.5.22"),
        ("opencode", "1.18.29"),
        ("opencode", "2.0.28"),
    ],
)
def test_native_session_reports_remain_reviewable(
    agent, version, repository, monkeypatch, tmp_path, settings
):
    settings.DATA_DIR = tmp_path / "data"
    if agent == "antigravity":
        monkeypatch.setattr(acp_session, "JsonChannel", AcpPeer)
        monkeypatch.setattr(acp_session, "preflight", lambda _: (["agy"], version))
    else:
        monkeypatch.setattr(opencode_session, "OpenCodeServer", OpenCodePeer)
        monkeypatch.setattr(opencode_session, "preflight", lambda _: (["opencode"], version))
    task = Task.objects.create(
        title="Plan a feature", repository=repository, frontier_agent=agent, status="plan"
    )
    task.runs.create(
        sequence=1,
        stage="plan",
        agent=agent,
        execution_settings={
            "agent": agent,
            "transport": "session",
            "effective_sandbox": "read-only",
        },
    )
    worker = Worker()
    try:
        assert worker.run_once()
        run = task.runs.first()
        assert run.state == "succeeded", run.error
        assert run.result == REPORT
        assert run.review_fingerprint
        assert run.session.provider_ref
        if agent == "antigravity":
            task.refresh_from_db()
            assert run.input_context["provider_commands"][0]["name"] == "context"
            monkeypatch.setenv("TORCHBEARER_ANTIGRAVITY_COMMAND", '["agy"]')
            act(
                task.pk,
                action="plan_message",
                revision=task.revision,
                run_id=run.pk,
                feedback="/context",
            )
            assert worker.run_once()
            command = task.runs.first()
            assert command.state == "blocked" and not command.review_fingerprint
            assert command.result["details"] == "Workspace context is current."
    finally:
        worker.sessions.close()
