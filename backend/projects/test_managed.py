from xml.etree import ElementTree

import pytest
from django.urls import reverse
from tasks.git import git

from .test_api import client as client
from .test_api import write

pytestmark = pytest.mark.django_db


def test_managed_project_claims_free_folder_and_scaffolds_git(client, tmp_path, monkeypatch):
    # The application's Git helper intentionally clears inherited GIT_* overrides.
    from projects import managed

    original_git = managed.git

    def configured_git(folder, *args, **kwargs):
        return original_git(
            folder, "-c", "user.name=Test", "-c", "user.email=test@example.com", *args, **kwargs
        )

    monkeypatch.setattr(managed, "git", configured_git)
    url = reverse("project-new")
    first = write(client, "post", url, {"name": "New project", "parent": str(tmp_path)})
    second = write(client, "post", url, {"name": "New project", "parent": str(tmp_path)})
    assert first.status_code == second.status_code == 201
    assert not first.json()["warning"]
    path = tmp_path / "new-project"
    assert first.json()["project"]["path"] == str(path)
    assert second.json()["project"]["path"] == str(tmp_path / "new-project-2")
    assert (path / "README.md").read_text(encoding="utf-8") == "# New project\n"
    emblem = first.json()["project"]["emblem"]
    assert emblem["monogram"] == "NP"
    assert second.json()["project"]["emblem"] == emblem
    svg = ElementTree.parse(path / "assets" / "icon.svg")
    namespace = {"svg": "http://www.w3.org/2000/svg"}
    assert svg.find("svg:text", namespace).text == emblem["monogram"]
    assert svg.find("svg:rect", namespace).get("fill") == emblem["color"]
    assert git(path, "log", "-1", "--format=%s") == "Initial commit"
