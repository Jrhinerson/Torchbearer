import pytest
from connections.models import GitHubConnection
from django.urls import reverse
from rest_framework.test import APIClient

from .github_updates import github
from .models import Task


@pytest.mark.django_db
def test_issue_refresh_review_retries_and_archive_preserve_task(monkeypatch):
    connection = GitHubConnection.objects.create(login="octo", account_id=42, cli_login="octo")
    task = Task.objects.create(
        title="Fix retries",
        description="Original",
        github_repository="acme/tools",
        github_issue_number=15,
        github_issue_id=123,
    )
    issue = {"id": 123, "number": 15, "title": "Fix retries", "body": "Updated", "state": "open"}

    class Client:
        def repository_json(self, path, token):
            return issue

    monkeypatch.setattr(
        github, "repository_query", lambda callback: callback(Client(), "fake", connection)
    )
    client = APIClient(enforce_csrf_checks=True)
    csrf = client.get("/api/v1/csrf/").json()["csrfToken"]
    updates = reverse("task-github-updates")
    review = reverse("task-github-review", kwargs={"pk": task.pk})

    def post(url, payload):
        return client.post(url, payload, format="json", HTTP_X_CSRFTOKEN=csrf)

    response = post(updates, {})
    assert response.status_code == 200
    update = response.json()["tasks"][0]
    payload = {
        "action": "review",
        "revision": update["revision"],
        "version": update["github_issue_version"],
    }
    assert post(review, payload).status_code == 200
    assert post(review, payload).status_code == 409
    assert post(updates, {}).json()["tasks"] == []
    issue["state"] = "closed"
    update = post(updates, {}).json()["tasks"][0]
    assert (
        post(
            review,
            {
                "action": "archive",
                "revision": update["revision"],
                "version": update["github_issue_version"],
            },
        ).status_code
        == 200
    )
    assert client.get(reverse("task-list")).json() == []
    task.refresh_from_db()
    assert task.description == "Original" and task.archived_at
