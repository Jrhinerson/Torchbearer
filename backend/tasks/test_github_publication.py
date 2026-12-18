import pytest
from connections.api import GitHubRequestError
from connections.models import GitHubConnection
from django.urls import reverse
from django.utils import timezone
from projects.models import Project
from rest_framework.test import APIClient

from . import github_publication as app
from .git import git
from .models import AgentRun, Decision, PullRequestDraft, Repository, Task
from .workspaces import ensure_workspace, fingerprint


@pytest.mark.django_db
def test_publish_checks_approval_and_resumes_at_failed_pull_request(
    tmp_path, settings, monkeypatch
):
    settings.DATA_DIR = tmp_path / "data"
    source, remote = tmp_path / "source", tmp_path / "remote.git"
    source.mkdir()
    remote.mkdir()
    git(source, "init", "-b", "main")
    git(source, "config", "user.name", "Publication tests")
    git(source, "config", "user.email", "publication@example.invalid")
    git(source, "commit", "--allow-empty", "-m", "Initial")
    git(remote, "init", "--bare", "-b", "main")
    git(source, "push", str(remote), "main")
    project = Project.objects.create(
        path=str(source),
        name="Tools",
        github_repository="acme/tools",
        github_repository_id=77,
    )
    repository = Repository.objects.create(path=str(source), name="Tools")
    task = Task.objects.create(
        title="Fix retries",
        repository=repository,
        project=project,
        base_branch="main",
        status="final_approval",
        completed_at=timezone.now(),
        github_repository="acme/tools",
        github_issue_number=15,
    )
    workspace = ensure_workspace(task)
    changed = workspace / "retry.py"
    changed.write_text("enabled = True\n", encoding="utf-8")
    reviewed = fingerprint(task)
    run = AgentRun.objects.create(
        task=task,
        agent="codex",
        stage="code_review",
        sequence=2,
        state="succeeded",
        result={"outcome": "complete"},
        review_fingerprint=reviewed,
    )
    approval = Decision.objects.create(
        task=task,
        run=run,
        action="final_approve",
        from_stage="final_approval",
        to_stage="final_approval",
        task_revision=0,
        review_fingerprint=reviewed,
    )
    PullRequestDraft.objects.create(
        task=task,
        approval=approval,
        commit_message="Fix retries",
        title="Fix retries",
        base="main",
    )
    connection = GitHubConnection.objects.create(login="octo", account_id=42, cli_login="octo")

    class GitHub:
        attempts = 0

        def repository_json(self, path, token):
            assert path == "/repos/acme/tools"
            return {"id": 77, "full_name": "acme/tools", "permissions": {"push": True}}

        def api_page(self, *args, **kwargs):
            return [], False

        def repository_post(self, path, token, body):
            assert path == "/repos/acme/tools/pulls" and body["draft"]
            assert body["body"] == "Refs #15"
            self.attempts += 1
            if self.attempts == 1:
                raise GitHubRequestError("Simulated GitHub failure")
            return {
                "number": 53,
                "head": {
                    "sha": git(workspace, "rev-parse", "HEAD"),
                    "ref": task.branch,
                    "repo": {"id": 77},
                },
                "base": {"ref": "main", "repo": {"id": 77}},
            }

    remote_api = GitHub()
    monkeypatch.setattr(
        app.github, "repository_query", lambda callback: callback(remote_api, "fake", connection)
    )
    monkeypatch.setattr(app, "_push_url", lambda path, repository: str(remote))
    client = APIClient(enforce_csrf_checks=True)
    csrf = client.get("/api/v1/csrf/").json()["csrfToken"]
    url = reverse("task-github-publish", kwargs={"pk": task.pk})

    def post(body):
        return client.post(url, body, format="json", HTTP_X_CSRFTOKEN=csrf)

    preview = post({})
    assert preview.status_code == 200
    assert git(workspace, "rev-parse", "HEAD") == task.base_commit
    confirmation = {"confirmation": preview.json()["confirmation"]}
    changed.write_text("enabled = False\n", encoding="utf-8")
    assert post(confirmation).status_code == 409
    changed.write_text("enabled = True\n", encoding="utf-8")
    interrupted = post(confirmation).json()
    assert interrupted["step"] == "pull_request"
    assert "Simulated GitHub failure" in interrupted["error"]
    commit = interrupted["commit"]
    assert interrupted["pushed"] and git(remote, "rev-parse", task.branch) == commit
    assert git(workspace, "status", "--porcelain") == ""
    result = post(confirmation).json()
    assert result["pull_number"] == 53 and result["commit"] == commit
    assert post(confirmation).json()["pull_number"] == 53
    assert remote_api.attempts == 2
