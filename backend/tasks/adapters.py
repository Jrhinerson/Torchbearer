"""Small CLI adapters with bounded JSONL output and one normalized result contract."""

import json
import os
import queue
import re
import subprocess
import threading
import time
from datetime import UTC, datetime

from .cli import LABELS, resolve_command
from .execution import policy_for
from .processes import ProcessTree
from .results import profiled, result_schema, validate_workflow_report
from .run_usage import RunUsage

RESULT_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "outcome": {"type": "string", "enum": ["complete", "blocked", "failed"]},
        "summary": {"type": "string"},
        "details": {"type": "string"},
        "tests": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "properties": {
                    "command": {"type": "string"},
                    "outcome": {"type": "string", "enum": ["pass", "fail", "not_run"]},
                    "details": {"type": "string"},
                },
                "required": ["command", "outcome", "details"],
            },
        },
    },
    "required": ["outcome", "summary", "details", "tests"],
}
MINIMUM_VERSIONS = {
    "codex": (0, 162, 0),
    "claude": (2, 1, 259),
    "pi": (0, 74, 0),
    "antigravity": (1, 5, 1),
    "opencode": (1, 18, 29),
}
MAX_RECORD = 2 * 1024 * 1024
MAX_OUTPUT = 20 * 1024 * 1024
LOG_LIMIT = 128000
MAX_ACTIVITY_ITEMS = 100
LOG_FLUSH_SECONDS = 0.5
ACTIVITY_FLUSH_SECONDS = 0.25


def _safe_text(value, limit):
    if not isinstance(value, str):
        return ""
    cleaned = " ".join(re.sub(r"[\x00-\x1f\x7f]+", " ", value).split())
    if len(cleaned) <= limit:
        return cleaned
    return cleaned[: max(0, limit - 1)].rstrip() + "…"


def _tool_target(args):
    if not isinstance(args, dict):
        return ""
    for key in ("file_path", "path", "command", "cmd", "pattern", "query", "url", "target", "name"):
        value = args.get(key)
        if isinstance(value, str) and value.strip():
            return _safe_text(value, 240)
    return ""


def _normalize_tool(name, args=None):
    raw = _safe_text(name or "Tool", 48) or "Tool"
    lowered = raw.lower()
    if lowered in {"read", "read_file", "view_file"}:
        kind, label = "read", "Read"
    elif lowered in {"edit", "multiedit", "edit_file", "replace_file_content", "file_change"}:
        kind, label = "edit", "Edit"
    elif lowered in {"write", "write_file", "write_to_file"}:
        kind, label = "write", "Write"
    elif lowered in {"bash", "shell", "exec", "command_execution", "run_command"}:
        kind, label = "bash", "Bash"
    elif lowered in {"grep", "glob", "find", "ls", "search", "web_search", "websearch", "ripgrep"}:
        kind = "search"
        label = raw.capitalize() if raw.islower() else raw
    else:
        kind, label = "tool", raw
    return kind, label, _tool_target(args)


def _codex_file_change_target(item):
    changes = item.get("changes")
    if not isinstance(changes, list):
        return ""
    paths = [
        _safe_text(entry.get("path"), 120)
        for entry in changes
        if isinstance(entry, dict) and isinstance(entry.get("path"), str)
    ]
    paths = [path for path in paths if path]
    if not paths:
        return ""
    if len(paths) <= 3:
        return _safe_text(", ".join(paths), 240)
    return _safe_text(f"{', '.join(paths[:3])} (+{len(paths) - 3} more)", 240)


class RunnerFailure(Exception):
    def __init__(self, message, state="failed"):
        super().__init__(message)
        self.state = state


def preflight(agent):
    try:
        command = resolve_command(agent)
        if not command:
            raise ValueError(f"Install {LABELS[agent]} and add it to PATH.")
        info = subprocess.run(
            [*command, "--version"],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            timeout=15,
            check=False,
            encoding="utf-8",
            errors="replace",
            **({"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}),
        )
        version = re.search(r"\b(\d+)\.(\d+)\.(\d+)\b", info.stdout)
        if info.returncode or not version:
            raise ValueError(f"Could not read {LABELS[agent]}'s version. Check its installation.")
        if tuple(map(int, version.groups())) < MINIMUM_VERSIONS[agent]:
            minimum = ".".join(map(str, MINIMUM_VERSIONS[agent]))
            raise ValueError(f"Update {LABELS[agent]} to {minimum} or newer.")
        return command, version.group()
    except (OSError, ValueError, subprocess.TimeoutExpired) as error:
        raise RunnerFailure(str(error), "blocked") from error


def arguments(agent, stage, schema_path, workflow=None, execution_settings=None):
    selected = execution_settings or {}
    policy = policy_for(stage, workflow)
    sandbox = selected.get("sandbox", "default")
    if sandbox not in {"default", "read-only", "workspace-write"} or (
        sandbox == "workspace-write" and not policy.can_write
    ):
        raise RunnerFailure("The selected sandbox is incompatible with this stage.", "blocked")
    options = []
    if selected.get("model"):
        options += ["--model", selected["model"]]
    thinking = selected.get("thinking", "default")
    if thinking != "default":
        options += (
            ["-c", f"model_reasoning_effort={json.dumps(thinking)}"]
            if agent == "codex"
            else ["--effort" if agent == "claude" else "--thinking", thinking]
        )
    speed = selected.get("speed", "default")
    if speed != "default":
        if agent != "codex" or speed not in {"standard", "fast"}:
            raise RunnerFailure("The selected speed is unsupported.", "blocked")
        options += [
            "-c",
            'service_tier="priority"' if speed == "fast" else 'service_tier="default"',
        ]
    if agent == "codex":
        sandbox = (
            ("workspace-write" if policy.can_write else "read-only")
            if sandbox == "default"
            else sandbox
        )
        return [
            "-a",
            "never",
            "exec",
            "--json",
            "--ephemeral",
            "--sandbox",
            sandbox,
            "--output-schema",
            str(schema_path),
            *options,
            "-",
        ]
    if agent == "claude":
        tools = "Read,Grep,Glob"
        if policy.can_write and sandbox != "read-only":
            tools += ",Edit,Write,Bash"
        elif policy.can_shell and sandbox != "read-only":
            tools += ",Bash"
        return [
            "-p",
            "--output-format",
            "stream-json",
            "--verbose",
            "--permission-prompts",
            "none",
            "--tools",
            tools,
            "--allowedTools",
            tools,
            "--json-schema",
            json.dumps(result_schema(RESULT_SCHEMA, workflow)),
            *options,
        ]
    tools = "read,grep,find,ls"
    if policy.can_write and sandbox != "read-only":
        tools += ",edit,write,bash"
    elif policy.can_shell and sandbox != "read-only":
        tools += ",bash"
    return ["--mode", "json", "--no-session", "--tools", tools, *options]


def validate_result(value, stage, workflow=None):
    if isinstance(value, str):
        text = value.strip()
        if text.startswith("```json\n") and text.endswith("```"):
            text = text[8:-3].strip()
        try:
            value = json.loads(text)
        except ValueError as error:
            raise RunnerFailure(
                "The agent did not return the required JSON result. Review its log and retry."
            ) from error
    fields = {"outcome", "summary", "details", "tests"}
    if profiled(workflow):
        fields |= {"workflow_steps", "artifacts"}
    if not isinstance(value, dict) or set(value) != fields:
        raise RunnerFailure("The agent result is missing required fields.")
    if value["outcome"] not in {"complete", "blocked", "failed"}:
        raise RunnerFailure("The agent returned an invalid outcome.")
    for field, limit in [("summary", 4000), ("details", 60000)]:
        if (
            not isinstance(value[field], str)
            or not value[field].strip()
            or len(value[field]) > limit
        ):
            raise RunnerFailure(f"The agent returned invalid {field}.")
    tests = value["tests"]
    if not isinstance(tests, list) or len(tests) > 100:
        raise RunnerFailure("The agent returned an invalid test report.")
    for test in tests:
        if (
            not isinstance(test, dict)
            or set(test) != {"command", "outcome", "details"}
            or test["outcome"] not in {"pass", "fail", "not_run"}
            or not isinstance(test["command"], str)
            or not test["command"].strip()
            or len(test["command"]) > 2000
            or not isinstance(test["details"], str)
            or len(test["details"]) > 8000
        ):
            raise RunnerFailure("The agent returned an invalid test report entry.")
    if (
        policy_for(stage, workflow).requires_commands
        and value["outcome"] == "complete"
        and (not tests or any(test["outcome"] != "pass" for test in tests))
    ):
        raise RunnerFailure("Integrate cannot complete without passing validation commands.")
    if profiled(workflow):
        try:
            validate_workflow_report(value, stage, workflow)
        except ValueError as error:
            raise RunnerFailure(str(error)) from error
    return value


class Events:
    def __init__(self, agent):
        self.agent = agent
        self.result = None
        self.complete = False
        self.failure = ""
        self.denied = False
        self.activity = []
        self._activity_index = {}
        self._activity_started = {}
        self._activity_seq = 0
        self.activity_dirty = False

    def activity_snapshot(self):
        return [dict(item) for item in self.activity]

    def _trim_activity(self):
        if len(self.activity) <= MAX_ACTIVITY_ITEMS:
            return
        while len(self.activity) > MAX_ACTIVITY_ITEMS:
            drop_at = next(
                (i for i, item in enumerate(self.activity) if item["status"] != "running"), 0
            )
            removed = self.activity.pop(drop_at)
            self._activity_started.pop(removed["id"], None)
        self._activity_index = {item["id"]: index for index, item in enumerate(self.activity)}

    def _start_activity(self, item_id, kind, label, target):
        self._activity_seq += 1
        key = _safe_text(str(item_id), 80) if item_id else f"step-{self._activity_seq}"
        safe_label = _safe_text(label, 48) or "Tool"
        safe_target = _safe_text(target, 240)
        if key in self._activity_index:
            entry = self.activity[self._activity_index[key]]
            entry["kind"] = kind
            entry["label"] = safe_label
            if safe_target:
                entry["target"] = safe_target
            entry["status"] = "running"
        else:
            self._activity_started[key] = time.monotonic()
            self.activity.append(
                {
                    "id": key,
                    "kind": kind,
                    "label": safe_label,
                    "target": safe_target,
                    "status": "running",
                    "started_at": datetime.now(UTC).isoformat(),
                    "duration_ms": None,
                }
            )
            self._activity_index[key] = len(self.activity) - 1
            self._trim_activity()
        self.activity_dirty = True

    def _finish_activity(self, item_id, status, kind="tool", label="Tool", target=""):
        key = _safe_text(str(item_id), 80) if item_id else ""
        if key and key in self._activity_index:
            entry = self.activity[self._activity_index[key]]
            entry["status"] = status
            started = self._activity_started.pop(key, None)
            if started is not None:
                entry["duration_ms"] = max(0, round((time.monotonic() - started) * 1000))
            if not entry["target"] and target:
                entry["target"] = _safe_text(target, 240)
        else:
            self._activity_seq += 1
            fallback = key or f"step-{self._activity_seq}"
            self.activity.append(
                {
                    "id": fallback,
                    "kind": kind,
                    "label": _safe_text(label, 48) or "Tool",
                    "target": _safe_text(target, 240),
                    "status": status,
                    "started_at": None,
                    "duration_ms": None,
                }
            )
            self._activity_index[fallback] = len(self.activity) - 1
            self._trim_activity()
        self.activity_dirty = True

    def _feed_codex_item(self, kind, item):
        if not isinstance(item, dict):
            return
        itype = item.get("type")
        iid = item.get("id")
        if itype == "agent_message":
            if kind == "item.completed":
                self.result = item.get("text", "")
            return
        failed = item.get("status") == "failed"
        if itype == "command_execution":
            tool_kind, label, target = "bash", "Bash", item.get("command", "")
            failed = failed or item.get("exit_code") not in (None, 0)
        elif itype == "file_change":
            tool_kind, label, target = "edit", "Edit", _codex_file_change_target(item)
        elif itype == "mcp_tool_call":
            tool_kind, label, _ = _normalize_tool(item.get("tool"))
            target = item.get("server") or item.get("tool") or ""
            failed = failed or bool(item.get("error"))
        elif itype == "web_search":
            tool_kind, label, target = "search", "Search", item.get("query", "")
        else:
            return
        if kind == "item.started":
            self._start_activity(iid, tool_kind, label, target)
        else:
            self._finish_activity(iid, "failed" if failed else "complete", tool_kind, label, target)

    def feed(self, line):
        try:
            event = json.loads(line)
        except ValueError as error:
            raise RunnerFailure(
                "The CLI returned invalid JSONL output. Check its supported version."
            ) from error
        if not isinstance(event, dict):
            raise RunnerFailure("The CLI returned an invalid protocol record.")
        kind = event.get("type")
        if self.agent == "codex":
            if kind in {"item.started", "item.completed"}:
                self._feed_codex_item(kind, event.get("item"))
            if kind == "turn.completed":
                self.complete = True
            if kind in {"turn.failed", "error"}:
                self.failure = str(event.get("error") or event.get("message") or "Codex failed.")[
                    :2000
                ]
        elif self.agent == "claude":
            if kind == "assistant":
                content = (event.get("message") or {}).get("content", [])
                if isinstance(content, list):
                    for block in content:
                        if isinstance(block, dict) and block.get("type") == "tool_use":
                            tool_kind, tool_label, target = _normalize_tool(
                                block.get("name"), block.get("input")
                            )
                            self._start_activity(block.get("id"), tool_kind, tool_label, target)
            elif kind == "user":
                content = (event.get("message") or {}).get("content", [])
                if isinstance(content, list):
                    for block in content:
                        if isinstance(block, dict) and block.get("type") == "tool_result":
                            status = "failed" if block.get("is_error") else "complete"
                            self._finish_activity(block.get("tool_use_id"), status)
            if kind == "result":
                self.complete = True
                self.result = event.get("structured_output") or event.get("result", "")
                self.denied = self.denied or bool(event.get("permission_denials"))
                if event.get("is_error"):
                    self.failure = str(
                        event.get("result") or event.get("errors") or "Claude Code failed."
                    )[:2000]
            if kind == "system" and event.get("subtype") == "permission_denied":
                self.denied = True
        else:
            if kind == "tool_execution_start":
                tool_kind, tool_label, target = _normalize_tool(
                    event.get("toolName"), event.get("args")
                )
                self._start_activity(event.get("toolCallId"), tool_kind, tool_label, target)
            elif kind == "tool_execution_end":
                status = "failed" if event.get("isError") else "complete"
                tool_kind, tool_label, _ = _normalize_tool(event.get("toolName"), None)
                self._finish_activity(event.get("toolCallId"), status, tool_kind, tool_label, "")
            message = event.get("message", {})
            if kind == "message_end" and message.get("role") == "assistant":
                self.result = "".join(
                    part.get("text", "")
                    for part in message.get("content", [])
                    if part.get("type") == "text"
                )
                if message.get("stopReason") in {"error", "aborted"}:
                    self.failure = message.get("errorMessage") or "Pi stopped before completion."
            if kind in {"agent_end", "agent_settled"}:
                self.complete = True
                if event.get("aborted"):
                    self.failure = "Pi was aborted."
            if kind == "auto_retry_end" and not event.get("success"):
                self.failure = str(event.get("finalError") or "Pi's request failed.")[:2000]
        return event


def execute(
    agent,
    stage,
    prompt,
    cwd,
    schema_path,
    on_log,
    should_stop,
    on_started=lambda version: None,
    timeout=1800,
    workflow=None,
    execution_settings=None,
    on_activity=lambda activity: None,
    on_usage=lambda usage: None,
    on_text=lambda text: None,
):
    command, version = preflight(agent)
    schema_path.parent.mkdir(parents=True, exist_ok=True)
    schema_path.write_text(json.dumps(result_schema(RESULT_SCHEMA, workflow)), encoding="utf-8")
    parser = Events(agent)
    usage = RunUsage(agent)
    events = queue.Queue(maxsize=200)
    log = ""
    total = 0
    started = time.monotonic()
    last_log = started
    last_activity = started
    log_dirty = False
    # Do not inherit Git variables that could redirect operations into another repository.
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    tree = ProcessTree(
        [*command, *arguments(agent, stage, schema_path, workflow, execution_settings)], cwd, env
    )

    def flush(force=False):
        nonlocal last_log, last_activity, log_dirty
        now = time.monotonic()
        if log_dirty and (force or now - last_log >= LOG_FLUSH_SECONDS):
            on_log(log)
            log_dirty = False
            last_log = now
        if parser.activity_dirty and (force or now - last_activity >= ACTIVITY_FLUSH_SECONDS):
            on_activity(parser.activity_snapshot())
            parser.activity_dirty = False
            last_activity = now

    def read(stream, source):
        try:
            while chunk := stream.readline(MAX_RECORD + 1):
                events.put((source, chunk))
                if len(chunk) > MAX_RECORD:
                    break
        finally:
            events.put((source, None))

    readers = [
        threading.Thread(target=read, args=(stream, name), daemon=True)
        for stream, name in [(tree.process.stdout, "stdout"), (tree.process.stderr, "stderr")]
    ]
    for reader in readers:
        reader.start()

    # Writing on a separate thread keeps cancellation responsive if a CLI never consumes stdin.
    def send_prompt():
        try:
            tree.process.stdin.write(prompt.encode("utf-8"))
            tree.process.stdin.close()
        except OSError, ValueError:
            pass

    writer = threading.Thread(target=send_prompt, daemon=True)
    writer.start()
    closed = set()
    stream_complete = False
    try:
        on_started(version)
        while len(closed) < 2 or tree.process.poll() is None:
            stop = should_stop()
            if stop:
                raise RunnerFailure(
                    "Run cancelled."
                    if stop == "cancelled"
                    else "Worker stopped; review the workspace before retrying.",
                    stop,
                )
            if time.monotonic() - started > timeout:
                raise RunnerFailure(
                    "The agent exceeded the run timeout. Review its workspace before retrying."
                )
            try:
                source, chunk = events.get(timeout=0.1)
            except queue.Empty:
                flush()
                continue
            if chunk is None:
                closed.add(source)
                flush()
                continue
            total += len(chunk)
            if total > MAX_OUTPUT or len(chunk) > MAX_RECORD:
                raise RunnerFailure("The agent exceeded the output limit.")
            text = chunk.decode("utf-8", errors="replace")
            log = (log + text)[-LOG_LIMIT:]
            log_dirty = True
            if source == "stdout" and text.strip():
                event = parser.feed(text)
                usage.feed(event)
                message = event.get("message")
                if event.get("type") in {"assistant", "message_end"} and isinstance(message, dict):
                    content = message.get("content")
                    if message.get("role") == "assistant" and isinstance(content, list):
                        on_text(
                            "\n".join(
                                part["text"]
                                for part in content
                                if isinstance(part, dict)
                                and part.get("type") == "text"
                                and isinstance(part.get("text"), str)
                            )
                        )
                if agent == "codex" and event.get("type") == "item.completed":
                    item = event.get("item")
                    if isinstance(item, dict) and item.get("type") == "agent_message":
                        on_text(str(item.get("text") or ""))
            flush()
        code = tree.process.wait()
        stream_complete = code == 0 and parser.complete and not parser.failure
        if parser.denied:
            raise RunnerFailure(
                "A required tool was denied by the CLI permission policy. Review the log.",
                "blocked",
            )
        if parser.failure:
            raise RunnerFailure(parser.failure)
        if code != 0:
            raise RunnerFailure(
                f"{LABELS[agent]} exited with code {code}. "
                "Check the log for authentication or configuration errors."
            )
        if not parser.complete or parser.result is None:
            raise RunnerFailure("The CLI exited without a completed agent result.")
        return validate_result(parser.result, stage, workflow), version
    finally:
        tree.stop()
        writer.join(timeout=2)
        # Drain any bounded queue backlog so reader threads can finish after the process is killed.
        while any(reader.is_alive() for reader in readers):
            try:
                events.get(timeout=0.1)
            except queue.Empty:
                pass
            for reader in readers:
                reader.join(timeout=0.05)
        tree.close()
        flush(force=True)
        on_usage(usage.snapshot(complete=stream_complete))
