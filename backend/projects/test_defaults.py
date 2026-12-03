import pytest
from django.urls import reverse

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
        "default_routing_mode": "hybrid",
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
    assert inherited["routing_mode"] == "hybrid"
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
