"""Prepare and persist a local pull request handoff from accepted evidence."""

from django.db import transaction
from django.shortcuts import get_object_or_404
from projects.github import canonical_origin
from rest_framework import serializers
from rest_framework.response import Response

from .git import git
from .models import AgentRun, PullRequestDraft, PullRequestPublication, Task
from .views import LocalView
from .workflow import Conflict
from .workspaces import changes, checked_workspace


def accepted_review(task):
    approval = task.decisions.filter(action="final_approve").select_related("run").last()
    if (
        not task.completed_at
        or not approval
        or not approval.run
        or approval.run.state != AgentRun.State.SUCCEEDED
        or approval.run.stage != "code_review"
        or approval.run.result.get("outcome") != "complete"
        or not approval.review_fingerprint
        or approval.review_fingerprint != approval.run.review_fingerprint
    ):
        return None
    return approval


def local_target(task):
    if not task.workspace_path or not task.repository_id:
        return "", ""
    try:
        path = checked_workspace(task)
        origin = canonical_origin(git(path, "remote", "get-url", "origin", timeout=3))
    except ValueError:
        return "", ""
    base = task.base_branch
    if not base:
        try:
            ref = git(path, "symbolic-ref", "refs/remotes/origin/HEAD", timeout=3)
            base = ref.removeprefix("refs/remotes/origin/")
        except ValueError:
            pass
    return origin, base


def issue_reference(task, repository, close_issue):
    if not task.github_issue_number:
        return ""
    prefix = "Closes" if close_issue else "Refs"
    owner = (
        "" if task.github_repository.casefold() == repository.casefold() else task.github_repository
    )
    return f"{prefix} {owner}#{task.github_issue_number}"


def draft_handoff(task, approval):
    origin, base = local_target(task)
    mapped = task.project.github_repository if task.project else ""
    repository = mapped or origin or task.github_repository
    if not repository:
        return {"available": False}
    try:
        result = changes(task)
        current = result["fingerprint"] == approval.review_fingerprint
        files = result["files"] if current else []
    except AttributeError, OSError, ValueError:
        current, files = False, []
    prior = (
        task.decisions.filter(
            action="approve", from_stage="integrate", run__sequence__lt=approval.run.sequence
        )
        .select_related("run")
        .last()
    )
    accepted_tests = prior.run.result.get("tests", []) if prior and prior.run else []
    summary = approval.run.result.get("summary") or task.title
    draft = PullRequestDraft.objects.filter(task=task, approval=approval).first()
    publication = PullRequestPublication.objects.filter(task=task).first()
    body = f"## Summary\n\n{summary}"
    if accepted_tests:
        lines = [
            f"- {item.get('command', 'Validation')}: {item.get('outcome', '')}"
            for item in accepted_tests
            if isinstance(item, dict)
        ]
        body += "\n\n## Validation\n\n" + "\n".join(lines)
    fields = {
        "commit_message": draft.commit_message if draft else task.title,
        "title": draft.title if draft else task.title,
        "body": draft.body if draft else body[:16000],
        "base": draft.base if draft else base,
        "close_issue": draft.close_issue if draft else False,
    }
    return {
        "available": True,
        "approval": approval.pk,
        "attempt": approval.run.sequence,
        "draft_revision": draft.revision if draft else 0,
        "task_revision": task.revision,
        "repository": repository,
        "branch": task.branch,
        "matches_origin": bool(origin and origin == repository.casefold()),
        "stale": not current,
        "publication": {
            "step": publication.step,
            "commit": publication.commit,
            "pushed": publication.pushed,
            "pull_number": publication.pull_number,
            "repository": publication.intent["repository"],
            "error": publication.error,
        }
        if publication
        else None,
        "files": files,
        "validation": accepted_tests,
        "reference": issue_reference(task, repository, False),
        "closing_reference": issue_reference(task, repository, True),
        **fields,
    }


class DraftEditSerializer(serializers.Serializer):
    task_revision = serializers.IntegerField(min_value=0)
    draft_revision = serializers.IntegerField(min_value=0)
    approval = serializers.IntegerField(min_value=1)
    commit_message = serializers.CharField(max_length=200)
    title = serializers.CharField(max_length=200)
    body = serializers.CharField(max_length=16000, allow_blank=True)
    base = serializers.CharField(max_length=250, allow_blank=True)
    close_issue = serializers.BooleanField()


class GitHubDraftView(LocalView):
    def get(self, request, pk):
        task = get_object_or_404(Task.objects.select_related("project", "repository"), pk=pk)
        approval = accepted_review(task)
        return Response(draft_handoff(task, approval) if approval else {"available": False})

    def post(self, request, pk):
        data = DraftEditSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        values = data.validated_data
        task_revision = values.pop("task_revision")
        draft_revision = values.pop("draft_revision")
        approval_id = values.pop("approval")
        with transaction.atomic():
            task = get_object_or_404(Task, pk=pk, archived_at__isnull=True)
            approval = accepted_review(task)
            if not approval or approval.pk != approval_id or task.revision != task_revision:
                raise Conflict("The accepted attempt changed. Reload the handoff.")
            if PullRequestPublication.objects.filter(task=task).exists():
                raise Conflict("Publication already started with the saved draft.")
            draft = PullRequestDraft.objects.filter(task=task).first()
            revision = draft.revision if draft and draft.approval_id == approval.pk else 0
            if revision != draft_revision:
                raise Conflict("The pull request draft was edited. Reload it and try again.")
            PullRequestDraft.objects.update_or_create(
                task=task, defaults={"approval": approval, "revision": revision + 1, **values}
            )
        return Response(draft_handoff(task, approval))
