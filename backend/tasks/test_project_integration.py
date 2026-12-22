from importlib import import_module

import pytest
from django.apps import apps
from django.db import connection
from django.db.models import F
from django.urls import reverse
from projects.models import Project
from projects.readiness import project_readiness

from . import workflow
from .conftest import csrf
from .git import git
from .models import Repository, Task

pytestmark = pytest.mark.django_db


@pytest.mark.parametrize(
    ("mode", "agent"),
    [
        ("frontier", "codex"),
        ("frontier", "claude"),
        ("local_only", None),
    ],
)
def test_selected_git_project_uses_existing_execution_repository(
    local_client, repository, fake_cli, mode, agent
):
    project = Project.objects.create(name="Saved project", path=repository.path)
    response = local_client.post(
        reverse("task-list"),
        {
            "title": "Plan the selected project",
            "project_id": str(project.id),
            "routing_mode": mode,
            "frontier_agent": agent,
        },
        format="json",
        **csrf(local_client),
    )
    assert response.status_code == 201
    saved = response.json()
    assert saved["routing_mode"] == mode
    assert saved["frontier_agent"] == agent
    assert saved["repository"] == str(repository.id)
    assert saved["project"]["id"] == str(project.id)
    assert Repository.objects.count() == 1
    fake_cli(agent or "pi")
    response = local_client.post(
        reverse("task-action", kwargs={"pk": saved["id"]}),
        {"action": "start", "revision": saved["revision"]},
        format="json",
        **csrf(local_client),
    )
    assert response.status_code == 200
    assert response.json()["status"] == "plan"
    assert response.json()["latest_run"]["state"] == "queued"
    assert response.json()["latest_run"]["agent"] == (agent or "pi")


def test_selected_git_project_registers_execution_repository(local_client, repository):
    project = Project.objects.create(name="New saved project", path=repository.path)
    repository.delete()
    response = local_client.post(
        reverse("task-list"),
        {"title": "Use a new Git project", "project_id": str(project.id)},
        format="json",
        **csrf(local_client),
    )
    assert response.status_code == 201
    assert Repository.objects.get(id=response.json()["repository"]).path == project.path


@pytest.mark.django_db(transaction=True)
def test_start_rejects_task_updated_during_repository_check(repository, monkeypatch, fake_cli):
    project = Project.objects.create(name="Saved project", path=repository.path)
    task = Task.objects.create(
        title="Plan later", project=project, repository=repository, routing_mode="frontier"
    )

    def check_project(project):
        assert not connection.in_atomic_block
        Task.objects.filter(pk=task.pk).update(revision=F("revision") + 1)
        return project_readiness(project)

    monkeypatch.setattr(workflow, "project_readiness", check_project)
    fake_cli("codex")
    with pytest.raises(workflow.Conflict, match="The task changed"):
        workflow.act(task.pk, action="start", revision=task.revision)

    task.refresh_from_db()
    assert task.status == "backlog"
    assert task.revision == 1
    assert not task.runs.exists()
    assert not task.decisions.exists()


def test_ordinary_folder_project_remains_a_valid_backlog_task(local_client, tmp_path):
    project = Project.objects.create(name="Ordinary folder", path=str(tmp_path))
    response = local_client.post(
        reverse("task-list"),
        {"title": "Capture folder work", "project_id": str(project.id)},
        format="json",
        **csrf(local_client),
    )
    assert response.status_code == 201
    assert response.json()["repository"] is None
    assert response.json()["project"]["id"] == str(project.id)


def test_mismatched_project_and_repository_are_rejected(local_client, repository, tmp_path):
    project = Project.objects.create(name="Different folder", path=str(tmp_path))
    response = local_client.post(
        reverse("task-list"),
        {
            "title": "Ambiguous source",
            "project_id": str(project.id),
            "repository": str(repository.id),
        },
        format="json",
        **csrf(local_client),
    )
    assert response.status_code == 400
    assert "repository" in response.json()
    assert Task.objects.count() == 0


def test_backlog_repository_change_keeps_project_context_consistent(
    local_client, repository, tmp_path
):
    old_project = Project.objects.create(name="Previous folder", path=str(tmp_path))
    selected_project = Project.objects.create(name="Git project", path=repository.path)
    task = Task.objects.create(title="Select an execution repository", project=old_project)
    response = local_client.patch(
        reverse("task-detail", kwargs={"pk": task.id}),
        {"repository": str(repository.id), "revision": task.revision},
        format="json",
        **csrf(local_client),
    )
    assert response.status_code == 200
    assert response.json()["project"]["id"] == str(selected_project.id)
    assert response.json()["revision"] == 1
    assert response.json()["routing_mode"] == "frontier"
    assert response.json()["frontier_agent"] == "codex"


def test_backlog_edit_saves_details_and_checkout_at_one_revision(
    local_client, repository, tmp_path
):
    old_project = Project.objects.create(name="Ordinary folder", path=str(tmp_path))
    project = Project.objects.create(name="Git project", path=repository.path)
    git(repository.path, "branch", "release")
    task = Task.objects.create(title="Draft", project=old_project)
    url = reverse("task-detail", args=[task.pk])
    headers = csrf(local_client)
    response = local_client.patch(
        url,
        {
            "revision": 0,
            "title": " Updated title ",
            "description": "Updated description",
            "project_id": str(project.pk),
            "base_branch": "release",
            "routing_mode": "frontier",
            "frontier_agent": "claude",
            "work_type": "bug",
        },
        format="json",
        **headers,
    )
    assert response.status_code == 200
    task.refresh_from_db()
    assert task.revision == 1
    assert task.title == "Updated title" and task.description == "Updated description"
    assert task.project == project and task.repository == repository
    assert task.base_branch == "release" and task.workspace_mode == "worktree"
    assert task.routing_mode == "frontier" and task.frontier_agent == "claude"
    assert task.work_type_id == "bug" and task.workflow_snapshot["key"] == "diagnose-regression"
    assert not task.runs.exists()

    for settings in (
        {"base_branch": "missing"},
        {"workspace_mode": "local", "base_branch": "release"},
        {"project_id": None, "workspace_mode": "local"},
    ):
        response = local_client.patch(
            url, {"revision": 1, "title": "Rejected", **settings}, format="json", **headers
        )
        assert response.status_code == 400
    response = local_client.patch(url, {"revision": 0, "title": "Stale"}, format="json", **headers)
    assert response.status_code == 409
    task.refresh_from_db()
    assert task.revision == 1 and task.title == "Updated title"
    assert task.project == project and task.base_branch == "release"

    response = local_client.patch(
        url, {"revision": 1, "workspace_mode": "local"}, format="json", **headers
    )
    assert response.status_code == 200
    assert response.json()["base_branch"] == ""
    response = local_client.patch(
        url, {"revision": 2, "project_id": None}, format="json", **headers
    )
    assert response.status_code == 200
    task.refresh_from_db()
    assert task.revision == 3 and task.project is None and task.repository is None
    assert task.workspace_mode == "worktree" and task.base_branch == ""


def test_text_edit_preserves_legacy_repository_and_source_issue(local_client, repository):
    task = Task.objects.create(
        title="Legacy task",
        repository=repository,
        github_repository="owner/repo",
        github_issue_number=17,
        description="Remove this description",
    )
    response = local_client.patch(
        reverse("task-detail", args=[task.pk]),
        {"revision": 0, "description": ""},
        format="json",
        **csrf(local_client),
    )
    assert response.status_code == 200
    task.refresh_from_db()
    assert task.description == "" and task.project is None and task.repository == repository
    assert task.github_repository == "owner/repo" and task.github_issue_number == 17
    assert task.work_type is None and task.workflow_snapshot == {}


@pytest.mark.django_db(transaction=True)
def test_merge_migration_preserves_existing_repositories_tasks_and_project_names(tmp_path):
    repository = Repository.objects.create(name="Legacy repository", path=str(tmp_path / "legacy"))
    legacy_task = Task.objects.create(
        title="Existing started task", repository=repository, status="plan"
    )
    project = Project.objects.create(name="Keep this name", path=repository.path, removed=True)
    project_task = Task.objects.create(title="Existing project draft", project=project)
    migration = import_module("tasks.migrations.0006_merge_projects_and_workflow")
    with connection.schema_editor() as editor:
        migration.preserve_repository_selections(apps, editor)
    legacy_task.refresh_from_db()
    project_task.refresh_from_db()
    project.refresh_from_db()
    assert legacy_task.project_id == project.id
    assert legacy_task.status == "plan" and legacy_task.repository_id == repository.id
    assert project_task.project_id == project.id and project_task.repository_id == repository.id
    assert project.name == "Keep this name" and project.removed


@pytest.mark.django_db(transaction=True)
def test_merge_migration_adds_existing_repositories_to_saved_projects(tmp_path):
    repository = Repository.objects.create(name="r" * 255, path=str(tmp_path))
    task = Task.objects.create(title="Existing task", repository=repository)
    migration = import_module("tasks.migrations.0006_merge_projects_and_workflow")
    with connection.schema_editor() as editor:
        migration.preserve_repository_selections(apps, editor)
    project = Project.objects.get(path=repository.path)
    task.refresh_from_db()
    assert project.name == "r" * 200
    assert not project.removed
    assert task.project_id == project.id
