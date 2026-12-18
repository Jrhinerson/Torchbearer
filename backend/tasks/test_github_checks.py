import pytest
from connections.models import GitHubConnection
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from .git import git
from .github_checks import github
from .models import GitHubCheckFollowup, GitHubPullRequest, Repository, Task
from .operations import projection
from .workspaces import ensure_workspace


@pytest.mark.django_db
def test_link_refresh_and_create_one_followup_per_failing_commit(monkeypatch):
    task = Task.objects.create(
        title="Fix retries",
        github_repository="acme/tools",
        github_issue_number=15,
        branch="feature/retries",
        status="final_approval",
        completed_at=timezone.now(),
    )
    connection = GitHubConnection.objects.create(login="octo", account_id=42, cli_login="octo")
    head = {"ref": task.branch, "sha": "a" * 40, "repo": {"full_name": "acme/tools", "id": 77}}
    checks = [
        {
            "id": 51,
            "name": "Integration tests",
            "status": "completed",
            "conclusion": "failure",
            "output": {"text": "Expected one delivery, received two."},
        }
    ]

    class Client:
        def repository_json(self, path, token):
            assert path == "/repos/acme/tools/pulls/53"
            return {
                "number": 53,
                "draft": True,
                "state": "open",
                "head": head,
                "base": {"ref": "main", "repo": {"full_name": "acme/tools", "id": 77}},
            }

        def api_page(self, path, token, **params):
            assert path == f"repos/acme/tools/commits/{head['sha']}/check-runs"
            return {"check_runs": checks}, False

    monkeypatch.setattr(
        github, "repository_query", lambda callback: callback(Client(), "fake", connection)
    )
    client = APIClient(enforce_csrf_checks=True)
    csrf = client.get("/api/v1/csrf/").json()["csrfToken"]
    url = reverse("task-github-pull", kwargs={"pk": task.pk})

    def post(payload):
        return client.post(
            url, {"revision": task.revision, **payload}, format="json", HTTP_X_CSRFTOKEN=csrf
        )

    response = post({"action": "link", "url": "https://github.com/acme/tools/pull/53"})
    assert response.status_code == 200
    pull = GitHubPullRequest.objects.get()
    assert pull.head_sha == head["sha"] and pull.failed
    project_task = Task.objects.select_related("github_pull").get(pk=task.pk)
    assert projection(project_task, {"available": False})["group"] == "needs_you"
    payload = {"action": "followup", "check_id": "51", "version": pull.version}
    first = post(payload).json()["followup_id"]
    assert post(payload).json()["followup_id"] == first
    followup = GitHubCheckFollowup.objects.get()
    assert followup.evidence["details"] == "Expected one delivery, received two."
    assert followup.head_sha == head["sha"]
    task.refresh_from_db()
    assert task.completed_at
    head["sha"] = "b" * 40
    checks[0].update(status="in_progress", conclusion=None)
    # Relinking the same pull request refreshes its current head without duplicating the link.
    assert (
        post({"action": "link", "url": "https://github.com/acme/tools/pull/53"}).status_code == 200
    )
    pull.refresh_from_db()
    assert not pull.failed and pull.head_sha == head["sha"]
    assert pull.checks[0]["state"] == "pending"


@pytest.mark.django_db
def test_merged_worktree_cleanup_preserves_dirty_files_and_the_branch(tmp_path, settings):
    settings.DATA_DIR = tmp_path / "data"
    source = tmp_path / "source"
    source.mkdir()
    git(source, "init", "-b", "main")
    git(
        source,
        "-c",
        "user.name=Tests",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "--allow-empty",
        "-m",
        "Initial",
    )
    repository = Repository.objects.create(path=str(source), name="Tools")
    task = Task.objects.create(title="Merged task", repository=repository)
    worktree = ensure_workspace(task)
    pull = GitHubPullRequest.objects.create(
        task=task,
        repository="acme/tools",
        repository_id=77,
        number=53,
        base="main",
        head=task.branch,
        head_sha=task.base_commit,
        state="merged",
        version="a" * 64,
    )
    dirty = worktree / "local.txt"
    dirty.write_text("local edits", encoding="utf-8")
    client = APIClient(enforce_csrf_checks=True)
    csrf = client.get("/api/v1/csrf/").json()["csrfToken"]
    url = reverse("task-github-pull", kwargs={"pk": task.pk})
    payload = {
        "revision": task.revision,
        "action": "complete",
        "version": pull.version,
        "cleanup": True,
    }
    assert client.post(url, payload, format="json", HTTP_X_CSRFTOKEN=csrf).status_code == 409
    assert dirty.exists()
    dirty.unlink()
    response = client.post(url, payload, format="json", HTTP_X_CSRFTOKEN=csrf)
    assert response.status_code == 200
    assert not worktree.exists()
    assert git(source, "rev-parse", task.branch) == task.base_commit
    assert response.json()["github_pull"]["completed_from_merge"]
