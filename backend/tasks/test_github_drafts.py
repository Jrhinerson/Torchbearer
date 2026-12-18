import pytest
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from . import github_drafts
from .models import AgentRun, Decision, PullRequestDraft, Task


@pytest.mark.django_db
def test_local_draft_uses_approval_and_persists_edits_without_a_git_write(monkeypatch):
    task = Task.objects.create(
        title="Fix retries",
        github_repository="acme/tools",
        github_issue_number=15,
        completed_at=timezone.now(),
        status="final_approval",
        branch="feature/retries",
    )
    run = AgentRun.objects.create(
        task=task,
        agent="codex",
        stage="code_review",
        sequence=2,
        state="succeeded",
        result={"outcome": "complete", "summary": "Reused the original result."},
        review_fingerprint="a" * 64,
    )
    approval = Decision.objects.create(
        task=task,
        run=run,
        action="final_approve",
        from_stage="final_approval",
        to_stage="final_approval",
        task_revision=5,
        review_fingerprint=run.review_fingerprint,
    )
    monkeypatch.setattr(github_drafts, "local_target", lambda task: ("acme/tools", "main"))
    monkeypatch.setattr(
        github_drafts,
        "changes",
        lambda task: {
            "fingerprint": run.review_fingerprint,
            "files": [{"name": "retry.py"}],
        },
    )
    client = APIClient(enforce_csrf_checks=True)
    csrf = client.get("/api/v1/csrf/").json()["csrfToken"]
    url = reverse("task-github-draft", kwargs={"pk": task.pk})
    draft = client.get(url).json()
    assert draft["approval"] == approval.pk and draft["attempt"] == 2
    assert draft["reference"] == "Refs #15"
    assert draft["files"] == [{"name": "retry.py"}] and not draft["stale"]
    assert not PullRequestDraft.objects.exists()
    updated = client.post(
        url,
        {**draft, "title": "Fix retry handling", "close_issue": True},
        format="json",
        HTTP_X_CSRFTOKEN=csrf,
    )
    assert updated.status_code == 200
    assert client.get(url).json()["title"] == "Fix retry handling"
    assert updated.json()["closing_reference"] == "Closes #15"
    assert client.post(url, draft, format="json", HTTP_X_CSRFTOKEN=csrf).status_code == 409
