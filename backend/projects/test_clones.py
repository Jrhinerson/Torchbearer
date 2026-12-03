import os
import uuid

import pytest
from django.urls import reverse
from tasks.git import git

from . import clone_worker
from .clone_worker import CloneWorker, install_checkout
from .models import Project, ProjectOperation
from .test_api import client as client
from .test_api import write

pytestmark = pytest.mark.django_db
URL = "https://github.com/example/project.git"


def queue_clone(client, path, key=None):
    return write(
        client,
        "post",
        reverse("project-clones"),
        {
            "url": URL,
            "path": str(path),
            "request_key": key or str(uuid.uuid4()),
        },
    )


def test_clone_reserves_project_and_supports_cancel_and_idempotency(client, tmp_path):
    target = tmp_path / "clone"
    key = str(uuid.uuid4())
    response = queue_clone(client, target, key)
    assert response.status_code == 202
    accepted = response.json()
    assert accepted["operation"]["state"] == "queued"
    emblem = accepted["project"]["emblem"]
    assert emblem["monogram"] == "CE"
    assert queue_clone(client, target, key).json() == accepted
    assert queue_clone(client, target).status_code == 409
    assert not target.exists()
    detail = reverse("project-detail", kwargs={"pk": accepted["project"]["id"]})
    assert write(client, "delete", detail).status_code == 409
    operation = reverse("project-clone", kwargs={"pk": accepted["operation"]["id"]})
    assert write(client, "post", operation, {"action": "cancel"}).json()["state"] == "cancelled"
    assert write(client, "post", operation, {"action": "retry"}).json()["attempt"] == 2
    assert client.get(detail).json()["emblem"] == emblem
    assert Project.objects.count() == ProjectOperation.objects.count() == 1


def test_worker_installs_real_checkout_and_never_replaces_destination(
    client, tmp_path, monkeypatch
):
    source = tmp_path / "source"
    source.mkdir()
    git(source, "init", "-b", "main")
    (source / "README.md").write_text("fixture", encoding="utf-8")
    git(source, "add", "README.md")
    git(
        source, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "Start"
    )
    target = tmp_path / "target"
    result = queue_clone(client, target).json()
    task = write(
        client,
        "post",
        reverse("task-list"),
        {
            "title": "Draft during clone",
            "project_id": result["project"]["id"],
        },
    ).json()
    assert task["repository"] is None
    action_url = reverse("task-action", kwargs={"pk": task["id"]})
    action = {"action": "start", "revision": task["revision"]}
    assert write(client, "post", action_url, action).status_code == 409
    monkeypatch.setattr(
        clone_worker,
        "clone_command",
        lambda _, checkout, **kw: (
            ["git", "clone", "--progress", "--", str(source), str(checkout)],
            os.environ.copy(),
        ),
    )
    assert CloneWorker().run_once()
    operation = ProjectOperation.objects.get(pk=result["operation"]["id"])
    assert operation.state == "succeeded", operation.error
    assert not operation.staging_identity
    assert git(target, "log", "-1", "--format=%s") == "Start"
    monkeypatch.setattr("tasks.workflow.resolve_command", lambda _: ["fake-agent"])
    started = write(client, "post", action_url, action)
    assert started.status_code == 200, started.json()
    assert started.json()["repository"]
    assert not list(tmp_path.glob(".torchbearer-clone-*"))
    existing = tmp_path / "existing"
    existing.mkdir()
    another = tmp_path / "another"
    another.mkdir()
    with pytest.raises(FileExistsError):
        install_checkout(another, existing)
    assert existing.is_dir() and another.is_dir()


def test_worker_recovers_checkout_moved_before_database_commit(client, tmp_path):
    target = tmp_path / "recover"
    queue_clone(client, target)
    worker = CloneWorker()
    operation = worker.claim()
    git_dir = target / ".git"
    git_dir.mkdir(parents=True)
    (git_dir / clone_worker.MARKER).write_text(
        clone_worker.marker_value(operation), encoding="ascii"
    )
    worker.recover()
    operation.refresh_from_db()
    assert operation.state == "succeeded"
