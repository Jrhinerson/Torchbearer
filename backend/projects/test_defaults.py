import pytest
from django.db import IntegrityError, transaction
from django.urls import reverse
from tasks.git import git

from .github import canonical_origin, github
from .models import Project
from .test_api import client as client
from .test_api import write

pytestmark = pytest.mark.django_db


def test_project_defaults_are_inherited_with_explicit_overrides_and_legacy_support(
    client, tmp_path
):
    projects = reverse("project-list")
    project = write(client, "post", projects, {"path": str(tmp_path)}).json()
    detail = reverse("project-detail", kwargs={"pk": project["id"]})
    defaults = {
        "revision": project["revision"],
        "default_routing_mode": "frontier",
        "default_frontier_agent": "claude",
        "default_work_type": "bug",
        "icon": "code",
    }
    updated = write(client, "patch", detail, defaults)
    assert updated.status_code == 200
    assert updated.json()["emblem"] is None
    assert write(client, "patch", detail, defaults).status_code == 409
    reset = write(
        client,
        "patch",
        detail,
        {"revision": updated.json()["revision"], "icon": "folder", "color": "gold"},
    )
    assert reset.status_code == 200
    assert reset.json()["emblem"] == project["emblem"]
    assert write(client, "patch", detail, {"default_routing_mode": "local_only"}).status_code == 400
    assert write(client, "patch", detail, {"icon": "../../not-an-icon"}).status_code == 400
    task_url = reverse("task-list")
    inherited = write(
        client,
        "post",
        task_url,
        {
            "title": "Inherited task",
            "project_id": project["id"],
            "inherit_project_work_type": True,
        },
    ).json()
    assert inherited["routing_mode"] == "frontier"
    assert inherited["frontier_agent"] == "claude"
    assert inherited["work_type"] == "bug"
    assert inherited["workflow_snapshot"]["key"] == "diagnose-regression"
    explicit = write(
        client,
        "post",
        task_url,
        {
            "title": "Explicit task",
            "project_id": project["id"],
            "inherit_project_work_type": True,
            "routing_mode": "local_only",
            "work_type": "maintenance",
        },
    ).json()
    assert explicit["work_type"] == "maintenance"
    assert explicit["routing_mode"] == "local_only" and explicit["frontier_agent"] is None
    legacy = write(
        client, "post", task_url, {"title": "Legacy", "project_id": project["id"]}
    ).json()
    assert legacy["work_type"] is None


def test_project_defaults_reject_hybrid(client, tmp_path):
    project = Project.objects.create(name="Project", path=str(tmp_path))
    detail = reverse("project-detail", kwargs={"pk": project.id})
    defaults = {"default_routing_mode": "hybrid", "default_frontier_agent": "claude"}
    response = write(client, "patch", detail, {"revision": project.revision, **defaults})
    assert response.status_code == 400
    assert "default_routing_mode" in response.json()
    with pytest.raises(IntegrityError), transaction.atomic():
        Project.objects.filter(pk=project.pk).update(**defaults)


def test_github_defaults_are_verified_and_apply_to_new_issue_tasks(client, tmp_path, monkeypatch):
    git(tmp_path, "init", "-b", "main")
    git(
        tmp_path,
        "-c",
        "user.name=Tests",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "--allow-empty",
        "-m",
        "Initial commit",
    )
    git(tmp_path, "remote", "add", "origin", "git@github.com:Acme/Tools.git")

    class Client:
        def repository_json(self, path, token):
            assert path == "/repos/acme/tools"
            return {"id": 42, "full_name": "Acme/Tools"}

    monkeypatch.setattr(github, "read", lambda callback: callback(Client(), "fixture"))
    project = write(client, "post", reverse("project-list"), {"path": str(tmp_path)}).json()
    detail = reverse("project-detail", kwargs={"pk": project["id"]})
    data = {
        "revision": project["revision"],
        "github_repository": "acme/tools",
        "github_base_branch": "main",
        "github_branch_pattern": "issues/{issue}-{slug}",
        "github_workflow": "diagnose-regression",
    }
    assert canonical_origin("ssh://git@github.com/ACME/Tools.git") == "acme/tools"
    assert canonical_origin("https://github.com.evil.invalid/acme/tools") == ""
    invalid = write(client, "patch", detail, {**data, "github_branch_pattern": "no-placeholder"})
    assert invalid.status_code == 400
    updated = write(client, "patch", detail, data)
    assert updated.status_code == 200
    assert updated.json()["github_repository_id"] == 42
    assert write(client, "patch", detail, data).status_code == 409
    task = write(
        client,
        "post",
        reverse("task-list"),
        {
            "title": "Retry a job",
            "project_id": project["id"],
            "github_repository": "ACME/tools",
            "github_issue_number": 15,
        },
    ).json()
    assert task["base_branch"] == "main"
    assert task["branch"] == "issues/15-retry-a-job"
    assert task["workflow_snapshot"]["key"] == "diagnose-regression"
