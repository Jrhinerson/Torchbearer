from pathlib import Path

import pytest
from django.urls import reverse
from projects.models import Project

from .conftest import csrf
from .git import git
from .models import Task
from .worker import Worker
from .workflow import act
from .workspaces import changes, ensure_workspace, fingerprint

pytestmark = pytest.mark.django_db


def test_worktrees_are_isolated_and_start_from_committed_code(repository, settings, tmp_path):
    settings.DATA_DIR = tmp_path / "data"
    source = Path(repository.path)
    (source / "README.md").write_text("Uncommitted personal work", encoding="utf-8")
    first = Task.objects.create(title="First", repository=repository)
    second = Task.objects.create(title="Second", repository=repository)
    path = ensure_workspace(first)
    other = ensure_workspace(second)
    assert path != other
    assert ensure_workspace(first) == path
    assert (path / "README.md").read_text(encoding="utf-8") == "Example project\n"
    before = fingerprint(first)
    (path / "README.md").write_text("Task changes", encoding="utf-8")
    assert fingerprint(first) != before
    assert (source / "README.md").read_text(encoding="utf-8") == "Uncommitted personal work"
    assert (other / "README.md").read_text(encoding="utf-8") == "Example project\n"


def test_fingerprint_covers_index_untracked_files_and_changes(repository, settings, tmp_path):
    settings.DATA_DIR = tmp_path / "data"
    task = Task.objects.create(title="Snapshots", repository=repository)
    path = ensure_workspace(task)
    original = fingerprint(task)
    new = path / "new.txt"
    new.write_text("new content", encoding="utf-8")
    untracked = fingerprint(task)
    assert original != untracked
    assert "new content" in changes(task)["diff"]
    assert changes(task)["files"] == [
        {"name": "new.txt", "untracked": True, "patch": "new content", "added": 1}
    ]
    git(path, "add", "new.txt")
    assert changes(task)["files"] == [{"name": "new.txt", "added": 1, "removed": 0}]
    assert fingerprint(task) != untracked
    new.write_text("changed again", encoding="utf-8")
    assert fingerprint(task) not in {untracked, original}


def test_workspace_cannot_be_redirected_outside_managed_directory(repository, settings, tmp_path):
    settings.DATA_DIR = tmp_path / "data"
    task = Task.objects.create(
        title="Bad path", repository=repository, workspace_path=repository.path
    )
    with pytest.raises(ValueError, match="path"):
        ensure_workspace(task)


def test_new_worktree_uses_the_selected_local_branch(repository, local_client, settings, tmp_path):
    settings.DATA_DIR = tmp_path / "data"
    source = Path(repository.path)
    project = Project.objects.create(name=repository.name, path=repository.path)
    git(source, "switch", "-c", "release/stable")
    (source / "release.txt").write_text("Selected branch", encoding="utf-8")
    git(source, "add", "release.txt")
    git(source, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "Base")
    base = git(source, "rev-parse", "HEAD")
    git(source, "switch", "main")
    branches = local_client.get(reverse("project-branches", args=[project.pk]))
    assert branches.json() == {
        "ready": True,
        "current_branch": "main",
        "branches": ["main", "release/stable"],
    }

    payload = {"title": "Branch task", "project_id": str(project.pk)}
    headers = csrf(local_client)
    for invalid in (
        {"base_branch": "HEAD"},
        {"base_branch": "release/stable", "workspace_mode": "local"},
    ):
        response = local_client.post(
            reverse("task-list"), {**payload, **invalid}, format="json", **headers
        )
        assert response.status_code == 400
        assert "base_branch" in response.json()
    response = local_client.post(
        reverse("task-list"),
        {**payload, "base_branch": "release/stable"},
        format="json",
        **headers,
    )
    assert response.status_code == 201
    task = Task.objects.get(pk=response.json()["id"])
    path = ensure_workspace(task)
    assert task.base_commit == base
    assert (path / "release.txt").is_file()
    assert git(source, "branch", "--show-current") == "main"
    assert not (source / "release.txt").exists()


def test_local_checkout_is_bound_at_queue_time(
    repository, local_client, settings, tmp_path, fake_cli
):
    settings.DATA_DIR = tmp_path / "data"
    settings.DATA_DIR.mkdir()
    fake_cli(scenario="implement")
    source = Path(repository.path)
    (source / "local.txt").write_text("Existing change", encoding="utf-8")
    headers = csrf(local_client)
    response = local_client.post(
        reverse("task-list"),
        {"title": "Local task", "repository": str(repository.pk), "workspace_mode": "local"},
        format="json",
        **headers,
    )
    assert response.status_code == 201
    task = Task.objects.get(pk=response.json()["id"])
    response = local_client.post(
        reverse("task-action", args=[task.pk]),
        {"action": "start", "revision": task.revision},
        format="json",
        **headers,
    )
    assert response.status_code == 200
    task.refresh_from_db()
    assert task.workspace_path == str(source)
    assert task.branch == "main"
    assert task.runs.get().input_fingerprint == fingerprint(task)
    assert "Existing change" in changes(task)["diff"]
    assert not (settings.DATA_DIR / "workspaces").exists()

    (source / "local.txt").write_text("Changed while queued", encoding="utf-8")
    worker = Worker()
    assert worker.run_once()
    blocked = task.runs.get()
    assert blocked.state == "blocked"
    assert "changed while queued" in blocked.error
    git(source, "switch", "-c", "other-branch")
    with pytest.raises(ValueError, match='Restore "main"'):
        ensure_workspace(task)
    git(source, "switch", "main")

    task.refresh_from_db()
    act(task.id, action="retry", revision=task.revision, run_id=blocked.id)
    assert worker.run_once()
    task.refresh_from_db()
    plan = task.runs.first()
    act(
        task.id,
        action="approve",
        revision=task.revision,
        run_id=plan.id,
        fingerprint=plan.review_fingerprint,
    )
    assert worker.run_once()
    assert task.runs.first().state == "succeeded"
    assert (source / "feature.txt").is_file()
    assert (source / "local.txt").read_text(encoding="utf-8") == "Changed while queued"
