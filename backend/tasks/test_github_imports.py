import pytest
from connections.models import GitHubConnection
from django.urls import reverse
from rest_framework.test import APIClient

from .github_imports import github
from .models import Task


@pytest.mark.django_db
def test_verified_import_reuses_task_and_preserves_failed_start(monkeypatch):
    connection = GitHubConnection.objects.create(login="octo", account_id=42, cli_login="octo")

    class Client:
        def repository_json(self, path, token):
            if path.casefold() == "/repos/acme/tools":
                return {"id": 10, "full_name": "Acme/Tools"}
            assert path == "/repos/Acme/Tools/issues/15"
            return {"id": 123, "number": 15, "title": "Fix retries", "body": "Acceptance criteria"}

    monkeypatch.setattr(
        github, "repository_query", lambda callback: callback(Client(), "fake", connection)
    )
    client = APIClient(enforce_csrf_checks=True)
    csrf = client.get("/api/v1/csrf/").json()["csrfToken"]
    url = reverse("task-github-import")
    data = {"repository": "acme/tools", "number": 15, "account_id": 42, "start": True}
    first = client.post(url, data, format="json", HTTP_X_CSRFTOKEN=csrf)
    second = client.post(
        url, {**data, "repository": "ACME/Tools"}, format="json", HTTP_X_CSRFTOKEN=csrf
    )
    assert first.status_code == 201
    assert second.status_code == 200
    assert first.json()["start_error"]
    assert first.json()["task"]["id"] == second.json()["task"]["id"]
    task = Task.objects.get()
    assert task.github_issue_id == 123
    assert task.github_issue_snapshot["body"] == "Acceptance criteria"
    assert task.description == ""
