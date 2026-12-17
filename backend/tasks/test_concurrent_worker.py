import threading

import pytest
from django.utils import timezone
from projects.clone_worker import CloneWorker

from . import worker as worker_module
from .models import AgentRun, Task, WorkerStatus
from .worker import Worker


@pytest.mark.django_db
def test_empty_worker_claims_only_read_the_database(django_assert_num_queries):
    with django_assert_num_queries(2) as queries:
        assert Worker().claim() is None
        assert CloneWorker().claim() is None
    assert all(query["sql"].startswith("SELECT") for query in queries.captured_queries)


@pytest.mark.django_db
def test_worker_claims_distinct_workspaces_and_waits_for_locked_checkout(repository, client):
    def add(title, mode):
        task = Task.objects.create(
            title=title, status="plan", repository=repository, workspace_mode=mode
        )
        return task.runs.create(stage="plan", agent="codex", sequence=1)

    first = add("Shared checkout one", "local")
    second = add("Shared checkout two", "local")
    independent = add("Independent worktree", "worktree")
    worker = Worker()
    WorkerStatus.objects.create(worker_id=worker.id, heartbeat=timezone.now())
    assert worker.claim().pk == first.pk
    assert worker.claim().pk == independent.pk
    assert worker.claim() is None
    data = client.get("/api/v1/operations/").json()
    assert next(agent for agent in data["agents"] if agent["id"] == "codex")["running"] == 2
    worker.finish(first, AgentRun.State.CANCELLED, {}, "Stopped", "", None)
    assert worker.claim().pk == second.pk
    independent.refresh_from_db()
    assert independent.state == AgentRun.State.RUNNING


def test_scheduler_occupies_two_slots(monkeypatch, settings):
    settings.TORCHBEARER_CONCURRENT_TASKS = 2
    worker = Worker()
    barrier = threading.Barrier(2)
    work = iter(["one", "two"])
    processed = []

    def process(value):
        barrier.wait(timeout=3)
        processed.append(value)
        worker.stop.set()

    monkeypatch.setattr(worker_module, "dispatch_follow_ups", lambda paused: None)
    monkeypatch.setattr(worker, "heartbeat", lambda: None)
    monkeypatch.setattr(worker, "claim", lambda: next(work, None))
    monkeypatch.setattr(worker, "process", process)
    worker.run_pool()
    assert sorted(processed) == ["one", "two"]
