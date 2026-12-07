"""Agent session lifecycle shared by the native transports."""

import hashlib
import json
import os
import queue
import re
import threading
import time
from collections import OrderedDict

from .adapters import MAX_OUTPUT, MAX_RECORD, Events, RunnerFailure, validate_result
from .conversation_requests import ask
from .models import AgentRun, AgentSession, ConversationRequest
from .processes import ProcessTree


def agent_environment():
    return {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}


class JsonChannel:
    """Own a child process and exchange bounded, newline-delimited JSON messages."""

    def __init__(self, command, cwd, env=None):
        self.tree = ProcessTree(command, cwd, env if env is not None else agent_environment())
        self.incoming = queue.Queue(maxsize=128)
        self.outgoing = queue.Queue(maxsize=64)
        self.closed = threading.Event()
        self.sequence = 0
        self.threads = [
            threading.Thread(target=self._read, daemon=True),
            threading.Thread(target=self._drain_errors, daemon=True),
            threading.Thread(target=self._write, daemon=True),
        ]
        for thread in self.threads:
            thread.start()

    @property
    def alive(self):
        return not self.closed.is_set() and self.tree.process.poll() is None

    def _receive(self, record):
        while not self.closed.is_set():
            try:
                self.incoming.put(record, timeout=0.1)
                return
            except queue.Full:
                continue

    def _read(self):
        try:
            stream = self.tree.process.stdout
            while line := stream.readline(MAX_RECORD + 1):
                if len(line) > MAX_RECORD:
                    self._receive(RunnerFailure("The agent sent an oversized protocol message."))
                    return
                try:
                    record = json.loads(line)
                except ValueError, UnicodeError:
                    self._receive(RunnerFailure("The agent returned invalid protocol JSON."))
                    return
                if not isinstance(record, dict):
                    self._receive(RunnerFailure("The agent returned an invalid protocol message."))
                    return
                self._receive((record, len(line)))
        except OSError:
            pass
        finally:
            self._receive(RunnerFailure("The agent connection closed before completing the turn."))

    def _drain_errors(self):
        try:
            while self.tree.process.stderr.read1(8192):
                if self.closed.is_set():
                    return
        except OSError, ValueError:
            pass

    def _write(self):
        try:
            while not self.closed.is_set():
                try:
                    data = self.outgoing.get(timeout=0.1)
                except queue.Empty:
                    continue
                self.tree.process.stdin.write(data)
                self.tree.process.stdin.flush()
        except OSError, ValueError:
            self._receive(RunnerFailure("The agent stopped accepting protocol messages."))

    def send(self, message):
        data = (json.dumps(message, ensure_ascii=False) + "\n").encode()
        if len(data) > MAX_RECORD:
            raise RunnerFailure("The agent request exceeds the protocol size limit.", "blocked")
        try:
            self.outgoing.put_nowait(data)
        except queue.Full as error:
            raise RunnerFailure("The agent stopped reading protocol requests.") from error

    def request(self, method, params=None):
        self.sequence += 1
        self.send({"jsonrpc": "2.0", "id": self.sequence, "method": method, "params": params or {}})
        return self.sequence

    def close(self):
        if self.closed.is_set():
            return
        self.closed.set()
        self.tree.close()
        for thread in self.threads:
            thread.join(timeout=0.5)


class LiveTurn:
    def __init__(self, turn):
        self.turn = turn
        self.events = Events(turn.run.agent)
        self.deadline = time.monotonic() + turn.timeout
        self.total = 0
        self.text = ""
        self.last_update = 0
        self.text_dirty = False
        self.requests = {}
        self.last_request_check = 0

    def check(self):
        if state := self.turn.should_stop():
            raise RunnerFailure(
                "Run cancelled." if state == "cancelled" else "Worker stopped during the turn.",
                state,
            )
        if time.monotonic() >= self.deadline:
            raise RunnerFailure("The agent exceeded the run timeout. Review its workspace.")
        if self.requests and time.monotonic() - self.last_request_check >= 0.16:
            self.last_request_check = time.monotonic()
            answers = ConversationRequest.objects.filter(
                pk__in=self.requests, answer__isnull=False
            ).values_list("pk", "answer")
            for identifier, answer in answers:
                self.requests.pop(identifier)(answer)

    def ask(self, kind, title, detail, fields, respond):
        if fields and (item := ask(self.turn.run, kind, title, detail, fields)):
            self.requests[item.pk] = respond
            return True
        return False

    def receive(self, channel, handle=lambda message: None):
        while True:
            self.check()
            self.flush()
            try:
                payload = channel.incoming.get(timeout=0.12)
            except queue.Empty:
                handle(None)
                continue
            if isinstance(payload, RunnerFailure):
                raise payload
            message, size = payload
            self.total += size
            if self.total > MAX_OUTPUT:
                raise RunnerFailure("The agent exceeded the output limit.")
            return message

    def rpc(self, channel, method, params=None, handle=lambda message: None):
        request_id = channel.request(method, params)
        while True:
            message = self.receive(channel, handle)
            if message.get("id") == request_id and "method" not in message:
                if error := message.get("error"):
                    detail = error.get("message") if isinstance(error, dict) else error
                    raise RunnerFailure(str(detail or f"The agent refused {method}.")[:2000])
                return message.get("result") or {}
            handle(message)

    def reply(self, text, *, append=False):
        if isinstance(text, str):
            self.text = ((self.text if append else "") + text)[:60000]
            self.text_dirty = True

    def flush(self, force=False):
        now = time.monotonic()
        if force or now - self.last_update >= 0.16:
            if self.text_dirty:
                self.turn.on_text(self.text)
                self.text_dirty = False
            if self.events.activity_dirty:
                self.turn.on_activity(self.events.activity_snapshot())
                self.events.activity_dirty = False
            self.last_update = now

    def result(self, value):
        self.flush(force=True)
        return validate_result(value, self.turn.run.stage, self.turn.workflow)

    def text_result(self, value):
        """Validate a terminal JSON report when the protocol has no output schema."""
        text = (value or "").strip()
        candidates = list(
            re.finditer(r'\{\s*"(?:outcome|summary|details|tests|artifacts|workflow_steps)"', text)
        )
        for match in reversed(candidates[-30:]):
            try:
                report, offset = json.JSONDecoder().raw_decode(text[match.start() :])
            except ValueError:
                continue
            if text[match.start() + offset :].strip() in {"", "```"}:
                return self.result(report)
        return self.result(text)


class SessionPool:
    def __init__(self, capacity=8):
        self.capacity = capacity
        self.transports = OrderedDict()
        self.lock = threading.Lock()

    def prepare(self, turn):
        run = turn.run
        scope = json.dumps(
            [run.stage, run.agent, str(turn.workspace), run.execution_settings, turn.workflow],
            sort_keys=True,
        ).encode()
        key = hashlib.sha256(scope).hexdigest()
        previous = run.task.runs.filter(sequence__lt=run.sequence).select_related("session").first()
        reusable = previous and (
            previous.state == AgentRun.State.SUCCEEDED
            or (
                previous.state == AgentRun.State.BLOCKED
                and previous.result.get("outcome") == "blocked"
            )
        )
        session = previous.session if reusable else None
        if not session or session.scope_key != key or not session.provider_ref:
            session = AgentSession.objects.create(
                task_id=run.task_id, stage=run.stage, agent=run.agent, scope_key=key
            )
        AgentRun.objects.filter(pk=run.pk).update(session=session)
        run.session = session
        return session

    def take(self, session):
        with self.lock:
            cached = self.transports.pop(session.task_id, None)
        if cached:
            session_id, transport = cached
            if session_id == session.pk and transport.alive:
                return transport
            transport.close()
        return None

    def keep(self, session, transport):
        stale = None
        with self.lock:
            self.transports[session.task_id] = (session.pk, transport)
            if len(self.transports) > self.capacity:
                _, stale = self.transports.popitem(last=False)
        if stale:
            stale[1].close()

    def close(self):
        with self.lock:
            transports = list(self.transports.values())
            self.transports.clear()
        for _, transport in transports:
            transport.close()


def save_provider_ref(session, reference):
    if not isinstance(reference, str) or not 0 < len(reference) <= 512:
        raise RunnerFailure("The agent did not return a valid conversation identifier.")
    session.provider_ref = reference
    session.save(update_fields=["provider_ref"])


def session_prompt(turn, resume):
    if not resume:
        return turn.prompt
    return json.dumps(
        {
            "feedback": turn.run.feedback,
            "instructions": turn.run.input_context["instructions"],
            "result_schema": turn.run.input_context["result_schema"],
            "conversation_context": turn.run.input_context.get("conversation_context", []),
        },
        ensure_ascii=False,
    )
