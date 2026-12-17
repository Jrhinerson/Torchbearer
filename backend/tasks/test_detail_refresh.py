import os

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from .models import AgentRun, Task
from .workspaces import ensure_workspace

pytestmark = pytest.mark.django_db


def test_unchanged_flow_skips_history_serialization_and_logs_invalidate_token(monkeypatch):
    task = Task.objects.create(title="Live log", status="plan")
    run = AgentRun.objects.create(
        task=task, sequence=1, stage="plan", agent="codex", state="running", log="first"
    )
    client = APIClient()
    path = f"/api/v1/tasks/{task.id}/flow/"
    first = client.get(path)
    etag = first["ETag"]
    assert first.status_code == 200
    from . import operations

    original = operations.flow

    def unexpected(*_):
        raise AssertionError("Unchanged flow must not load full history")

    monkeypatch.setattr(operations, "flow", unexpected)
    cached = client.get(path, HTTP_IF_NONE_MATCH=etag)
    assert cached.status_code == 304 and cached.content == b""
    assert client.get(path, HTTP_IF_NONE_MATCH="W/" + etag).status_code == 304
    monkeypatch.setattr(operations, "flow", original)
    AgentRun.objects.filter(pk=run.pk).update(log="other")
    changed = client.get(path, HTTP_IF_NONE_MATCH=etag)
    assert changed.status_code == 200 and changed["ETag"] != etag
    activity = [
        {
            "id": "step-1",
            "kind": "bash",
            "label": "Bash",
            "target": "pytest",
            "status": "running",
            "started_at": "2026-12-02T12:00:00+00:00",
            "duration_ms": None,
        }
    ]
    AgentRun.objects.filter(pk=run.pk).update(activity=activity)
    activity_changed = client.get(path, HTTP_IF_NONE_MATCH=changed["ETag"])
    assert activity_changed.status_code == 200
    assert activity_changed["ETag"] != changed["ETag"]
    assert activity_changed.json()["runs"][0]["activity"] == activity
    monkeypatch.setattr(operations, "flow", unexpected)
    assert client.get(path, HTTP_IF_NONE_MATCH=activity_changed["ETag"]).status_code == 304
    monkeypatch.setattr(operations, "flow", original)
    Task.objects.filter(pk=task.pk).update(revision=1)
    assert client.get(path, HTTP_IF_NONE_MATCH=activity_changed["ETag"]).status_code == 200


def test_recent_flow_keeps_graph_usage_and_access_to_all_attempts():
    task = Task.objects.create(title="Long conversation", status="integrate")
    attempts = AgentRun.objects.bulk_create(
        AgentRun(
            task=task,
            sequence=index,
            stage="plan" if index == 1 else "integrate",
            agent="codex",
            state="succeeded",
        )
        for index in range(1, 31)
    )
    client = APIClient()
    path = f"/api/v1/tasks/{task.id}/flow/"
    full = client.get(path)
    recent = client.get(path, HTTP_X_TORCHBEARER_HISTORY="recent", HTTP_IF_NONE_MATCH=full["ETag"])
    assert recent.status_code == 200
    payload = recent.json()
    assert all(payload[key] == full.json()[key] for key in ("nodes", "actions", "usage_summary"))
    assert len(payload["runs"]) == 24
    cached = client.get(
        path, HTTP_X_TORCHBEARER_HISTORY="recent", HTTP_IF_NONE_MATCH=recent["ETag"]
    )
    assert cached.status_code == 304

    runs = f"/api/v1/tasks/{task.id}/runs/"
    older = client.get(runs, {"before": payload["older_before"]}).json()
    assert older["older_before"] is None
    assert payload["runs"] + older["runs"] == full.json()["runs"]
    assert client.get(runs, {"run": attempts[0].pk}).json() == older["runs"][-1]


@pytest.mark.django_db(transaction=True)
def test_flow_reloads_if_a_run_finishes_while_reading_the_snapshot(monkeypatch):
    from . import operations
    from .worker import Worker

    task = Task.objects.create(title="Review ended during refresh", status="code_review")
    worker = Worker()
    run = AgentRun.objects.create(
        task=task,
        sequence=1,
        stage="code_review",
        agent="codex",
        state="running",
        worker_id=worker.id,
    )
    original = operations.flow_etag

    def finish_after_etag(current):
        etag = original(current)
        worker.finish(run, "failed", {"outcome": "failed"}, "Review failed", "", None)
        return etag

    monkeypatch.setattr(operations, "flow_etag", finish_after_etag)
    client = APIClient()
    path = f"/api/v1/tasks/{task.id}/flow/"
    recent = {"HTTP_X_TORCHBEARER_HISTORY": "recent"}
    response = client.get(path, **recent)
    assert response.status_code == 200
    payload = response.json()
    assert payload["revision"] == payload["task"]["revision"] == task.revision + 1
    assert payload["task"]["latest_run"]["state"] == payload["runs"][0]["state"] == "failed"
    assert client.get(path, HTTP_IF_NONE_MATCH=response["ETag"], **recent).status_code == 304


@pytest.mark.django_db(transaction=True)
def test_live_flow_reuses_settled_history_and_refreshes_totals_when_a_turn_finishes(monkeypatch):
    from . import operations
    from .models import Decision

    task = Task.objects.create(title="Long live conversation", status="plan")
    now = timezone.now()
    attempts = AgentRun.objects.bulk_create(
        AgentRun(
            task=task,
            sequence=index,
            stage="plan",
            agent="codex",
            state="succeeded",
            started_at=now,
            finished_at=now,
            usage={"input_tokens": 1, "estimated_cost_usd": "0.01"},
        )
        for index in range(1, 30)
    )
    latest = AgentRun.objects.create(
        task=task, sequence=30, stage="plan", agent="codex", state="running", started_at=now
    )
    Decision.objects.create(
        task=task,
        run=attempts[0],
        action="revise",
        from_stage="plan",
        to_stage="plan",
        task_revision=0,
    )
    client = APIClient()
    path = f"/api/v1/tasks/{task.id}/flow/"
    first = client.get(path, HTTP_X_TORCHBEARER_HISTORY="recent")
    history = first.json()
    assert len(history["runs"]) == 24 and len(history["decisions"]) == 1

    def unexpected(*args, **kwargs):
        raise AssertionError("A live update must reuse the settled graph")

    AgentRun.objects.filter(pk=latest.pk).update(live_text="New reply text")
    headers = {
        "HTTP_X_TORCHBEARER_HISTORY": "recent",
        "HTTP_X_TORCHBEARER_HISTORY_TOKEN": history["history_token"],
        "HTTP_IF_NONE_MATCH": first["ETag"],
    }
    with monkeypatch.context() as cached:
        cached.setattr(operations, "flow_graph", unexpected)
        patch = client.get(path, **headers).json()
    assert patch["history_unchanged"]
    assert len(patch["runs"]) == 1 and patch["runs"][0]["live_text"] == "New reply text"
    assert patch["nodes"] == history["nodes"]
    assert patch["usage_summary"] == history["usage_summary"]
    assert patch["decisions"] == []

    AgentRun.objects.filter(pk=latest.pk).update(
        state="succeeded", finished_at=now, usage={"input_tokens": 2, "estimated_cost_usd": "0.01"}
    )
    Task.objects.filter(pk=task.pk).update(revision=1)
    settled = client.get(path, **headers).json()
    assert not settled["history_unchanged"]
    assert settled["usage_summary"]["metrics"]["input_tokens"]["value"] == 31
    assert settled["usage_summary"] == client.get(path).json()["usage_summary"]


def test_fingerprint_only_check_detects_external_edits_without_loading_diff(
    repository, settings, tmp_path, monkeypatch
):
    settings.DATA_DIR = tmp_path / "data"
    task = Task.objects.create(title="Detect edits", repository=repository)
    workspace = ensure_workspace(task)
    client = APIClient()
    path = f"/api/v1/tasks/{task.id}/workspace/?fingerprint=1"

    def unexpected(*_):
        raise AssertionError("Fingerprint checks must not generate diff previews")

    monkeypatch.setattr("tasks.views.changes", unexpected)
    before = client.get(path).json()
    assert set(before) == {"fingerprint"}
    (workspace / "README.md").write_text("An external edit\n", encoding="utf-8")
    after = client.get(path).json()
    assert after["fingerprint"] != before["fingerprint"]


@pytest.mark.skipif(os.name != "nt", reason="Windows checkout notification cache")
def test_workspace_cache_detects_same_size_edit_with_restored_timestamp(
    repository, settings, tmp_path, monkeypatch
):
    from . import workspaces
    from .workspace_watch import workspace_watch

    settings.DATA_DIR = tmp_path / "data"
    task = Task.objects.create(title="Watch edits", repository=repository)
    workspace = ensure_workspace(task)
    file = workspace / "README.md"
    original = file.read_bytes()
    times = file.stat()
    exact_hash = workspaces._hash_workspace
    misses = []

    def tracked_hash(*args):
        misses.append(1)
        return exact_hash(*args)

    monkeypatch.setattr(workspaces, "_hash_workspace", tracked_hash)
    try:
        before = workspaces.fingerprint(task, reuse=True)

        def unexpected_git(*_):
            raise AssertionError("A verified checkout must avoid launching Git")

        with monkeypatch.context() as cached:
            cached.setattr(workspaces, "git", unexpected_git)
            cached.setattr(workspaces, "git_bytes", unexpected_git)
            assert workspaces.fingerprint(task, reuse=True) == before
        assert len(misses) == 1
        file.write_bytes(bytes([original[0] ^ 1]) + original[1:])
        os.utime(file, ns=(times.st_atime_ns, times.st_mtime_ns))
        after = workspaces.fingerprint(task, reuse=True)
        assert after == workspaces.fingerprint(task)
        assert after != before
    finally:
        workspace_watch.cache_clear()


@pytest.mark.skipif(os.name != "nt", reason="Windows checkout notification cache")
def test_workspace_cache_checks_linked_git_state_and_external_ignore_file(
    repository, settings, tmp_path
):
    from . import workspaces
    from .git import git
    from .workspace_watch import workspace_watch

    settings.DATA_DIR = tmp_path / "data"
    task = Task.objects.create(title="Watch Git metadata", repository=repository)
    workspace = ensure_workspace(task)
    ignore = tmp_path / "ignore"
    ignore.write_text("absent\n", encoding="utf-8")
    git(workspace, "config", "core.excludesFile", str(ignore))
    (workspace / "sample").write_text("Extra file", encoding="utf-8")
    try:
        initial = workspaces.fingerprint(task, reuse=True)
        stamp = ignore.stat()
        ignore.write_text("sample\n", encoding="utf-8")
        os.utime(ignore, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
        ignored = workspaces.fingerprint(task, reuse=True)
        assert ignored == workspaces.fingerprint(task) != initial

        git(workspace, "add", "-f", "sample")
        assert workspaces.fingerprint(task, reuse=True) == workspaces.fingerprint(task) != ignored
    finally:
        workspace_watch.cache_clear()
