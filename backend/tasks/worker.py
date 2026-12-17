"""One durable local worker per data directory. Interrupted work is never auto-repeated."""

import os
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta

from django.conf import settings
from django.db import connections, transaction
from django.db.models import F
from django.utils import timezone

from .adapters import RunnerFailure, execute
from .conversation_attachments import attachment_context
from .conversation_events import publish, publish_activity, publish_text
from .conversation_inputs import abandon_steers, dispatch_follow_ups
from .conversation_requests import expire
from .execution import policy_for
from .models import AgentRun, Task, WorkerStatus
from .prompts import prompt_for
from .provider_turns import Turn, execute_turn
from .session_runtime import SessionPool
from .workspaces import ensure_workspace, fingerprint


class WorkerLock:
    def __init__(self, name="agent-worker"):
        self.name = name

    def __enter__(self):
        settings.DATA_DIR.mkdir(parents=True, exist_ok=True)
        self.file = (settings.DATA_DIR / f"{self.name}.lock").open("a+b")
        self.file.seek(0, os.SEEK_END)
        if not self.file.tell():
            self.file.write(b"0")
            self.file.flush()
        self.file.seek(0)
        try:
            if os.name == "nt":
                import msvcrt

                msvcrt.locking(self.file.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(self.file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            self.file.close()
            worker = self.name.removesuffix("-worker").replace("-", " ")
            raise RuntimeError(
                f"Another {worker} worker already owns this data directory."
            ) from error
        return self

    def __exit__(self, *args):
        self.file.close()


def worker_status():
    row = WorkerStatus.objects.filter(pk=1).first()
    return {
        "available": bool(
            row and row.running and row.heartbeat > timezone.now() - timedelta(seconds=20)
        ),
        "heartbeat": row.heartbeat if row else None,
        "capacity": settings.TORCHBEARER_CONCURRENT_TASKS,
        "active_run": row.active_run_id if row else None,
        "worker_id": row.worker_id if row else None,
    }


class Worker:
    def __init__(self, stop=None, paused=None):
        if settings.DEMO_MODE:
            raise RuntimeError("Agent execution is disabled in demo mode.")
        self.id = uuid.uuid4()
        self.stop = stop or threading.Event()
        self.paused = paused or threading.Event()
        self.last_heartbeat = 0
        self.sessions = SessionPool()
        self.workspace_setup = threading.Lock()

    def heartbeat(self, active=None, force=False):
        if force or time.monotonic() - self.last_heartbeat >= 1:
            values = {
                "worker_id": self.id,
                "heartbeat": timezone.now(),
                "running": True,
                "active_run": active,
            }
            if not WorkerStatus.objects.filter(pk=1).update(**values):
                WorkerStatus.objects.create(pk=1, **values)
            self.last_heartbeat = time.monotonic()

    @transaction.atomic
    def recover(self):
        abandoned_runs = AgentRun.objects.filter(state="running")
        abandoned = list(abandoned_runs.values_list("task_id", flat=True))
        for run in abandoned_runs.only("id"):
            abandon_steers(run)
            expire(run)
        AgentRun.objects.filter(state="running").update(
            state="interrupted",
            finished_at=timezone.now(),
            error="The previous worker stopped. Review the workspace before explicitly retrying.",
        )
        Task.objects.filter(pk__in=abandoned).update(revision=F("revision") + 1)
        self.heartbeat(force=True)

    def claim(self):
        queued = AgentRun.objects.filter(state="queued")
        if self.paused.is_set() or not queued.exists():
            return None
        return self.claim_queued(queued)

    @transaction.atomic
    def claim_queued(self, queued):
        if self.paused.is_set():
            return None
        occupied = set(
            AgentRun.objects.filter(state="running").values_list("workspace_key", flat=True)
        )
        candidates = (
            queued.select_related("task__repository")
            .only("task_id", "task__workspace_mode", "task__repository__path")
            .order_by("created_at", "id")
        )
        for run in candidates.iterator(chunk_size=32):
            task = run.task
            if task.workspace_mode == Task.WorkspaceMode.LOCAL and task.repository:
                path = task.repository.path
            else:
                path = str(settings.DATA_DIR / "workspaces" / str(task.pk))
            key = os.path.normcase(os.path.normpath(path))
            if key in occupied:
                continue
            if AgentRun.objects.filter(pk=run.pk, state="queued").update(
                state="running", worker_id=self.id, started_at=timezone.now(), workspace_key=key
            ):
                Task.objects.filter(pk=run.task_id).update(revision=F("revision") + 1)
                run = AgentRun.objects.select_related("task__repository", "task__project").get(
                    pk=run.pk
                )
                publish(run, "state")
                return run
        return None

    @transaction.atomic
    def finish(self, run, state, result, error, snapshot, usage):
        # SQLite's IMMEDIATE transaction shares the write lock with cancellation requests.
        current = AgentRun.objects.only("state", "worker_id", "cancel_requested").get(pk=run.pk)
        if current.state != "running" or current.worker_id != self.id:
            return
        if current.cancel_requested:
            state, error = "cancelled", "Run cancelled."
        AgentRun.objects.filter(pk=run.pk).update(
            state=state,
            result=result,
            error=error[:4000],
            finished_at=timezone.now(),
            usage=usage,
            review_fingerprint=snapshot if state == "succeeded" else "",
        )
        Task.objects.filter(pk=run.task_id).update(
            revision=F("revision") + 1, updated_at=timezone.now()
        )
        abandon_steers(run)
        expire(run)
        publish(run, "state")

    def run_once(self):
        dispatch_follow_ups(self.paused)
        run = self.claim()
        if run is None:
            self.heartbeat()
            return False
        self.heartbeat(run, force=True)
        self.process(run, single=True)
        self.heartbeat(force=True)
        return True

    def process(self, run, single=False):
        state, result, error, snapshot = "failed", {}, "", ""
        usage = None
        last_check = 0
        cancelled = False

        def should_stop():
            nonlocal last_check, cancelled
            if self.stop.is_set():
                return "interrupted"
            if time.monotonic() - last_check >= 0.2:
                if single:
                    self.heartbeat(run)
                cancelled = AgentRun.objects.values_list("cancel_requested", flat=True).get(
                    pk=run.pk
                )
                last_check = time.monotonic()
            return "cancelled" if cancelled else None

        def record_usage(observed):
            nonlocal usage
            usage = observed

        try:
            with self.workspace_setup:
                workspace = ensure_workspace(run.task)
            before = fingerprint(run.task)
            if run.input_fingerprint and before != run.input_fingerprint:
                raise RunnerFailure(
                    "The workspace changed while queued. Review it and request a new run.",
                    "blocked",
                )
            run.input_fingerprint = before
            run.input_context = prompt_for(run)
            if context := attachment_context(run):
                run.input_context["conversation_context"] = context
            AgentRun.objects.filter(pk=run.pk).update(
                input_context=run.input_context, input_fingerprint=before
            )
            if stop := should_stop():
                raise RunnerFailure("The run was stopped before launch.", stop)
            turn = Turn(
                run=run,
                workspace=workspace,
                schema_path=settings.DATA_DIR
                / "run-artifacts"
                / str(run.id)
                / "result.schema.json",
                on_log=lambda log: AgentRun.objects.filter(pk=run.pk).update(log=log),
                on_activity=lambda activity: publish_activity(run, activity),
                should_stop=should_stop,
                on_started=lambda version: AgentRun.objects.filter(pk=run.pk).update(
                    cli_version=version
                ),
                timeout=settings.TORCHBEARER_RUN_TIMEOUT,
                on_usage=record_usage,
                on_text=lambda text: publish_text(run, text),
            )
            result = execute_turn(turn, self.sessions, execute)
            snapshot = fingerprint(run.task)
            if (
                not policy_for(run.stage, run.input_context.get("workflow")).can_write
                or run.execution_settings.get("effective_sandbox") == "read-only"
            ) and snapshot != before:
                raise RunnerFailure(
                    f"The {run.stage.title()} agent changed workspace files. "
                    "Review them before requesting another run.",
                    "blocked",
                )
            state = {"complete": "succeeded", "blocked": "blocked", "failed": "failed"}[
                result["outcome"]
            ]
            if state != "succeeded":
                error = result["summary"]
        except RunnerFailure as failure:
            state, error = failure.state, str(failure)
        except Exception as failure:
            state, error = "failed", f"{type(failure).__name__}: {failure}"
        finally:
            self.finish(run, state, result, error, snapshot, usage)

    def process_slot(self, run):
        try:
            self.process(run)
        finally:
            connections.close_all()

    def run_pool(self):
        capacity = settings.TORCHBEARER_CONCURRENT_TASKS
        with ThreadPoolExecutor(max_workers=capacity, thread_name_prefix="agent-turn") as executor:
            running = set()
            try:
                while not self.stop.is_set():
                    for future in [future for future in running if future.done()]:
                        running.remove(future)
                        future.result()
                    self.heartbeat()
                    if len(running) < capacity:
                        dispatch_follow_ups(self.paused)
                    while (
                        len(running) < capacity and not self.stop.is_set() and (run := self.claim())
                    ):
                        running.add(executor.submit(self.process_slot, run))
                    self.stop.wait(0.15)
            finally:
                self.stop.set()

    def run(self, once=False):
        with WorkerLock():
            self.recover()
            try:
                if once:
                    if not self.stop.is_set():
                        self.run_once()
                else:
                    self.run_pool()
            finally:
                self.sessions.close()
                WorkerStatus.objects.filter(pk=1, worker_id=self.id).update(
                    running=False, active_run=None, heartbeat=timezone.now()
                )
