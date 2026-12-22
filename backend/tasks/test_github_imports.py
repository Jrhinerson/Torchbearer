import pytest
from connections.models import GitHubConnection
from django.urls import reverse
from rest_framework.test import APIClient

from .github_imports import github
from .models import Task


@pytest.mark.django_db
@pytest.mark.parametrize(
    ("body", "start", "local_edit"),
    [
        ("## Acceptance criteria\n\n- [ ] Retry", False, "Edited locally"),
        ("Acceptance criteria", True, ""),
        (None, False, "Add missing steps"),
        pytest.param("x" * 10001, False, "", id="length-limit"),
    ],
)
def test_verified_import_prefills_only_new_tasks(monkeypatch, body, start, local_edit):
    connection = GitHubConnection.objects.create(login="octo", account_id=42, cli_login="octo")
    issue = {"id": 123, "number": 15, "title": "Fix retries", "body": body}

    class Client:
        def repository_json(self, path, token):
            if path.casefold() == "/repos/acme/tools":
                return {"id": 10, "full_name": "Acme/Tools"}
            assert path == "/repos/Acme/Tools/issues/15"
            return issue

    monkeypatch.setattr(
        github, "repository_query", lambda callback: callback(Client(), "fake", connection)
    )
    client = APIClient(enforce_csrf_checks=True)
    csrf = client.get("/api/v1/csrf/").json()["csrfToken"]
    url = reverse("task-github-import")
    data = {"repository": "acme/tools", "number": 15, "account_id": 42, "start": start}
    first = client.post(url, data, format="json", HTTP_X_CSRFTOKEN=csrf)
    assert first.status_code == 201
    # The fixture has no project. A failed start must still leave a usable task.
    assert bool(first.json()["start_error"]) is start
    expected = (body or "")[:10000]
    task = Task.objects.get()
    assert task.github_issue_id == 123
    assert first.json()["task"]["description"] == task.description == expected
    assert task.github_issue_snapshot["body"] == expected

    task.description = local_edit
    task.save(update_fields=["description"])
    issue["body"] = "Later change on GitHub"
    second = client.post(
        url,
        {**data, "repository": "ACME/Tools", "start": False},
        format="json",
        HTTP_X_CSRFTOKEN=csrf,
    )
    assert second.status_code == 200
    assert first.json()["task"]["id"] == second.json()["task"]["id"]
    task.refresh_from_db()
    assert second.json()["task"]["description"] == task.description == local_edit
    assert task.github_issue_snapshot["body"] == expected
