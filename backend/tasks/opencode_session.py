"""OpenCode's native local HTTP server and event stream."""

import base64
import http.client
import json
import queue
import re
import secrets
import threading
from urllib.parse import quote

from .adapters import MAX_RECORD, RunnerFailure, _normalize_tool, preflight
from .processes import ProcessTree
from .session_runtime import LiveTurn, agent_environment, save_provider_ref, session_prompt

LISTENER = re.compile(rb"(?:listening on|Listening on)\s+http://127\.0\.0\.1:(\d+)")


class OpenCodeServer:
    def __init__(self, command, cwd, version):
        password = secrets.token_urlsafe(24)
        self.authorization = "Basic " + base64.b64encode(f"opencode:{password}".encode()).decode()
        self.version = version
        self.v2 = int(version.split(".")[0]) >= 2
        self.prefix = "/api" if self.v2 else ""
        env = {
            **agent_environment(),
            "OPENCODE_PASSWORD": password,
            "OPENCODE_SERVER_PASSWORD": password,
            "OPENCODE_SERVER_USERNAME": "opencode",
        }
        self.tree = ProcessTree([*command, "serve", "--hostname=127.0.0.1", "--port=0"], cwd, env)
        self.port = None
        self.closed = threading.Event()
        self.incoming = queue.Queue(maxsize=128)
        self.ready = threading.Event()
        self.event_connection = None
        self.threads = [
            threading.Thread(target=self._stdout, daemon=True),
            threading.Thread(target=self._stderr, daemon=True),
        ]
        for thread in self.threads:
            thread.start()

    @property
    def alive(self):
        return not self.closed.is_set() and self.tree.process.poll() is None

    def _push(self, value):
        while not self.closed.is_set():
            try:
                self.incoming.put(value, timeout=0.1)
                return
            except queue.Full:
                continue

    def _stdout(self):
        try:
            while line := self.tree.process.stdout.readline(MAX_RECORD + 1):
                if len(line) > MAX_RECORD:
                    break
                if self.port is None and (match := LISTENER.search(line)):
                    port = int(match[1])
                    if 0 < port < 65536:
                        self.port = port
                        subscriber = threading.Thread(target=self._events, daemon=True)
                        self.threads.append(subscriber)
                        subscriber.start()
        except OSError:
            pass
        finally:
            self._push(RunnerFailure("The OpenCode server stopped unexpectedly."))

    def _stderr(self):
        try:
            while self.tree.process.stderr.read1(8192):
                if self.closed.is_set():
                    return
        except OSError, ValueError:
            pass

    def _events(self):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=8)
        self.event_connection = connection
        try:
            connection.request(
                "GET",
                self.prefix + "/event",
                headers={
                    "Authorization": self.authorization,
                    "Accept": "text/event-stream",
                },
            )
            response = connection.getresponse()
            if response.status != 200:
                raise OSError(f"HTTP {response.status}")
            if connection.sock:
                connection.sock.settimeout(None)
            self.ready.set()
            frames = []
            size = 0
            while line := response.readline(MAX_RECORD + 1):
                size += len(line)
                if size > MAX_RECORD:
                    raise OSError("OpenCode emitted an oversized event.")
                if line.startswith(b"data:"):
                    frames.append(line[5:].strip())
                if not line.strip():
                    if frames:
                        event = json.loads(b"\n".join(frames))
                        if event.get("type") not in {"server.heartbeat", "server.connected"}:
                            self._push((event, size))
                    size = 0
                    frames.clear()
        except OSError, ValueError, http.client.HTTPException, AttributeError:
            pass
        finally:
            connection.close()
            self._push(RunnerFailure("OpenCode's live event connection closed."))

    def wait_ready(self, live):
        while not self.ready.wait(0.12):
            live.check()
            try:
                event = self.incoming.get_nowait()
            except queue.Empty:
                continue
            if isinstance(event, RunnerFailure):
                raise event

    def request(self, method, path, data=None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=8)
        try:
            connection.request(
                method,
                self.prefix + path,
                json.dumps(data).encode() if data is not None else None,
                {"Authorization": self.authorization, "Content-Type": "application/json"},
            )
            response = connection.getresponse()
            payload = response.read(MAX_RECORD + 1)
            if response.status >= 400:
                raise RunnerFailure(f"OpenCode refused {method} {path} (HTTP {response.status}).")
            if len(payload) > MAX_RECORD:
                raise RunnerFailure("OpenCode returned an oversized response.")
            return json.loads(payload) if payload else None
        except (OSError, ValueError, http.client.HTTPException) as error:
            raise RunnerFailure(
                f"OpenCode's local server could not complete {method} {path}."
            ) from error
        finally:
            connection.close()

    def close(self):
        if self.closed.is_set():
            return
        self.closed.set()
        self.tree.close()
        for thread in list(self.threads):
            thread.join(timeout=0.5)


def permission_rules(write, v2):
    rules = {
        "*": "deny",
        "read": "allow",
        "glob": "allow",
        "grep": "allow",
        "list": "allow",
        "question": "allow",
    }
    if write:
        rules.update(edit="ask", write="ask", bash="ask")
    if v2:
        return [{"action": name, "resource": "*", "effect": rule} for name, rule in rules.items()]
    return [{"permission": name, "pattern": "*", "action": rule} for name, rule in rules.items()]


def opencode_question(server, live, data):
    identifier = quote(str(data.get("id") or ""), safe="")
    if not identifier:
        return
    questions = data.get("questions") or []
    fields = [
        {
            "id": str(index),
            "label": question.get("question") or "Question",
            "free_text": question.get("custom", True),
            "options": [
                {"id": option["label"], "label": option["label"]}
                for option in question.get("options", [])
                if option.get("label")
            ],
        }
        for index, question in enumerate(questions)
        if not question.get("multiple")
    ]

    def reply(answers):
        server.request(
            "POST",
            f"/question/{identifier}/reply",
            {"answers": [[answers[field["id"]]] for field in fields]},
        )

    if len(fields) != len(questions) or not live.ask(
        "question", "OpenCode has a question", "", fields, reply
    ):
        server.request("POST", f"/question/{identifier}/reject")


def execute_opencode(turn, pool):
    live = LiveTurn(turn)
    session = pool.prepare(turn)
    server = pool.take(session)
    resumed = bool(session.provider_ref)
    path = ""
    observed = False
    text_parts = {}
    activity_ids = set()
    assistant_messages = set()
    allowed_to_write = turn.run.execution_settings.get("effective_sandbox") == "workspace-write"

    def tool_activity(identifier, tool, status, args=None):
        kind, label, target = _normalize_tool(tool, args)
        if status in {"success", "completed", "error", "failed"}:
            live.events._finish_activity(
                identifier,
                "failed" if status in {"error", "failed"} else "complete",
                kind,
                label,
                target,
            )
        elif identifier not in activity_ids:
            activity_ids.add(identifier)
            live.events._start_activity(identifier, kind, label, target)

    def request_permission(data):
        request_id = quote(str(data.get("id") or ""), safe="")
        if not request_id:
            return
        endpoint = (
            f"{path}/permission/{request_id}/reply"
            if server.v2
            else f"/permission/{request_id}/reply"
        )
        title = str(data.get("permission") or data.get("action") or "Tool permission")
        if (
            allowed_to_write
            and title in {"edit", "write", "bash"}
            and live.ask(
                "permission",
                "Approve this OpenCode tool?",
                f"{title}\n{', '.join(data.get('patterns') or data.get('resources') or [])}",
                [
                    {
                        "id": "decision",
                        "label": "Permission",
                        "options": [
                            {"id": "once", "label": "Allow once"},
                            {"id": "reject", "label": "Decline"},
                        ],
                    }
                ],
                lambda answers: server.request("POST", endpoint, {"reply": answers["decision"]}),
            )
        ):
            return
        server.request("POST", endpoint, {"reply": "reject"})

    try:
        if server is None:
            command, version = preflight("opencode")
            server = OpenCodeServer(command, turn.workspace, version)
            server.wait_ready(live)
        turn.on_started(f"OpenCode Server {server.version}")
        rules = permission_rules(allowed_to_write, server.v2)
        if not resumed:
            body = (
                {"location": {"directory": str(turn.workspace)}, "permissions": rules}
                if server.v2
                else {"permission": rules}
            )
            result = server.request("POST", "/session", body)
            save_provider_ref(session, (result or {}).get("id"))
        path = f"/session/{quote(session.provider_ref, safe='')}"
        if resumed:
            server.request("PATCH", path, {"permissions" if server.v2 else "permission": rules})
        prompt = session_prompt(turn, resumed)
        body = {"text": prompt} if server.v2 else {"parts": [{"type": "text", "text": prompt}]}
        server.request("POST", f"{path}/{'prompt' if server.v2 else 'prompt_async'}", body)

        while True:
            event = live.receive(server)
            category = event.get("type")
            data = event.get("data") or event.get("properties") or {}
            part = data.get("part") or {}
            if (
                data.get("sessionID")
                or part.get("sessionID")
                or (data.get("info") or {}).get("sessionID")
            ) != session.provider_ref:
                continue
            if category == "message.updated":
                info = data.get("info") or {}
                if info.get("role") == "assistant":
                    assistant_messages.add(info.get("id"))
                    if info.get("error"):
                        raise RunnerFailure("OpenCode could not finish the assistant reply.")
                continue
            if category in {"permission.asked", "permission.requested"}:
                request_permission(data.get("request") or data)
            if category == "question.asked" and not server.v2:
                opencode_question(server, live, data)
            if (
                not server.v2
                and category.startswith("message.part.")
                and (data.get("messageID") or part.get("messageID")) not in assistant_messages
            ):
                continue
            if (
                category in {"message.part.delta", "session.text.delta"}
                and data.get("field", "text") == "text"
            ):
                key = data.get("partID") or data.get("id") or "reply"
                text_parts[key] = (text_parts.get(key, "") + str(data.get("delta") or ""))[:60000]
                observed = True
            elif category == "message.part.updated" and part.get("type") == "text":
                text_parts[part.get("id")] = str(part.get("text") or "")[:60000]
                observed = True
            elif category == "session.text.ended" and isinstance(data.get("text"), str):
                text_parts[data.get("id") or "reply"] = data["text"][:60000]
                observed = True
            elif category == "message.part.updated" and part.get("type") == "tool":
                state = part.get("state") or {}
                tool_activity(
                    part.get("callID") or part.get("id"),
                    part.get("tool"),
                    state.get("status"),
                    state.get("input"),
                )
            elif category in {"session.tool.called", "session.tool.success", "session.tool.failed"}:
                tool_activity(
                    data.get("id"), data.get("name"), category.rsplit(".", 1)[-1], data.get("input")
                )
            if text_parts:
                live.reply("\n".join(text_parts.values())[:60000])
            if category == "session.execution.succeeded" or (
                observed
                and (
                    category == "session.idle"
                    or (
                        category == "session.status"
                        and (data.get("status") or {}).get("type") == "idle"
                    )
                )
            ):
                break
            if category in {
                "session.error",
                "session.execution.failed",
                "session.execution.interrupted",
            }:
                raise RunnerFailure(
                    "OpenCode did not complete the turn. Check the provider configuration."
                )
        report = live.text_result(live.text)
        pool.keep(session, server)
        server = None
        return report
    except RunnerFailure as error:
        if server and path and error.state in {"cancelled", "interrupted"}:
            try:
                server.request("POST", path + ("/interrupt" if server.v2 else "/abort"))
            except RunnerFailure:
                pass
        raise
    finally:
        live.flush(force=True)
        if server:
            server.close()
