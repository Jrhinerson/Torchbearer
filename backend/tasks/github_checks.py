"""Track verified pull requests and resolve GitHub events through explicit actions."""

import hashlib
import json
import re
from contextlib import ExitStack

from connections.api import GitHubRequestError
from connections.connection import github
from connections.issues import REPOSITORY_PATTERN
from django.db import transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone
from projects.github import project_origin
from rest_framework import serializers
from rest_framework.response import Response

from .git import git
from .models import GitHubCheckFollowup, GitHubPullRequest, PullRequestPublication, Task
from .serializers import TaskSerializer
from .views import LocalView
from .worker import WorkerLock
from .workflow import ACTIVE, Conflict
from .workspaces import checked_workspace

PULL_URL = re.compile(r"\Ahttps://github\.com/([^/]+/[^/]+)/pull/([1-9][0-9]{0,15})/?\Z", re.I)
SHA = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")
FAILURE = {"failure", "timed_out", "cancelled", "action_required", "startup_failure", "stale"}


def _read_checks(client, token, repository, sha):
    checks = []
    for page in range(1, 6):
        result, more = client.api_page(
            f"repos/{repository}/commits/{sha}/check-runs",
            token,
            page=page,
            per_page=30,
            filter="latest",
        )
        if not isinstance(result, dict) or not isinstance(result.get("check_runs"), list):
            raise GitHubRequestError("GitHub returned invalid check data.")
        for run in result["check_runs"]:
            if not isinstance(run, dict) or type(run.get("id")) is not int:
                continue
            output = run.get("output") or {}
            name = str(run.get("name", "GitHub check"))[:150]
            conclusion = str(run.get("conclusion") or "")
            status = str(run.get("status") or "")
            if status == "completed" and conclusion in FAILURE:
                state = "failed"
            elif status == "completed":
                state = "passed" if conclusion == "success" else "neutral"
            else:
                state = "pending"
            details = str(output.get("text") or output.get("summary") or "")[:2000]
            checks.append(
                {
                    "id": str(run["id"]),
                    "name": name,
                    "state": state,
                    "conclusion": conclusion,
                    "details": details,
                }
            )
        if not more:
            break
    return checks


def _read_pull(client, token, repository, number):
    response = client.repository_json(f"/repos/{repository}/pulls/{number}", token)
    base, head = response.get("base") or {}, response.get("head") or {}
    target, source = base.get("repo") or {}, head.get("repo") or {}
    name, repo_id = target.get("full_name"), target.get("id")
    sha, source_repo = head.get("sha"), source.get("full_name") or repository
    if (
        response.get("number") != number
        or not isinstance(name, str)
        or name.casefold() != repository.casefold()
        or type(repo_id) is not int
        or repo_id <= 0
        or not isinstance(sha, str)
        or not SHA.fullmatch(sha)
        or not isinstance(source_repo, str)
        or not REPOSITORY_PATTERN.fullmatch(source_repo)
        or not all(isinstance(ref.get("ref"), str) and ref["ref"] for ref in (base, head))
    ):
        raise GitHubRequestError("GitHub did not return the expected pull request.")
    state = (
        "merged"
        if response.get("merged")
        else "closed"
        if response.get("state") == "closed"
        else "draft"
        if response.get("draft")
        else "open"
    )
    checks = _read_checks(client, token, source_repo, sha)
    failed = sorted(check["id"] for check in checks if check["state"] == "failed")
    event = [state, sha] if state == "merged" else [sha, failed] if failed else None
    return {
        "repository": name,
        "repository_id": repo_id,
        "number": number,
        "base": base["ref"],
        "head": head["ref"],
        "head_sha": sha,
        "state": state,
        "checks": checks,
        "failed": bool(failed) and state in {"open", "draft"},
        "version": hashlib.sha256(json.dumps(event).encode()).hexdigest() if event else "",
        "refreshed_at": timezone.now(),
    }


def refresh_pull(client, token, pull):
    values = _read_pull(client, token, pull.repository, pull.number)
    if values["repository_id"] != pull.repository_id:
        raise GitHubRequestError("The pull request no longer matches the linked repository.")
    return values


def _with_details(task):
    pull = getattr(task, "github_pull", None)
    return {"pull": TaskSerializer(task).data["github_pull"], "checks": pull.checks if pull else []}


def _link(task, url):
    match = PULL_URL.fullmatch(url)
    if not match or not REPOSITORY_PATTERN.fullmatch(match[1]):
        raise serializers.ValidationError("Paste a github.com pull request URL.")
    owner = task.project or task.repository
    target = task.project.github_repository if task.project else ""
    target = target or (project_origin(owner) if owner else "") or task.github_repository
    if not target or match[1].casefold() != target.casefold():
        raise Conflict("Choose a pull request in the task’s verified repository.")

    def read(client, token, connection):
        return _read_pull(client, token, match[1], int(match[2])), connection

    values, connection = github.repository_query(read)
    if (task.branch and values["head"] != task.branch) or (
        task.project
        and task.project.github_repository_id
        and task.project.github_repository_id != values["repository_id"]
    ):
        raise Conflict("The pull request repository or head branch does not match the task.")
    with transaction.atomic():
        github._check_current(connection)
        current = Task.objects.get(pk=task.pk)
        if current.revision != task.revision or current.archived_at:
            raise Conflict("The task changed. Reload it before linking a pull request.")
        existing = GitHubPullRequest.objects.filter(task=task).first()
        if existing and (existing.repository_id, existing.number) != (
            values["repository_id"],
            values["number"],
        ):
            raise Conflict("This task already has a verified pull request link.")
        GitHubPullRequest.objects.update_or_create(task=task, defaults=values)


def _followup(task, pull, check_id):
    check = next(
        (item for item in pull.checks if item["id"] == check_id and item["state"] == "failed"), None
    )
    if not check or pull.state not in {"open", "draft"}:
        raise Conflict("Choose a failing check on the current pull request commit.")
    existing = GitHubCheckFollowup.objects.filter(
        pull_request=pull,
        head_sha=pull.head_sha,
        check_id=check_id,
    ).first()
    if existing:
        return existing.task
    values = {
        "title": f"Investigate {check['name']} · PR #{pull.number}"[:200],
        "description": f"Investigate the failing GitHub check on commit {pull.head_sha}.",
        "work_type": "bug",
        "project_id": task.project_id
        if task.project and not (task.project.removed or task.project.archived_at)
        else None,
    }
    serializer = TaskSerializer(data=values)
    serializer.is_valid(raise_exception=True)
    followup = serializer.save()
    GitHubCheckFollowup.objects.create(
        task=followup,
        pull_request=pull,
        head_sha=pull.head_sha,
        check_id=check_id,
        evidence={
            **check,
            "commit": pull.head_sha,
            "repository": pull.repository,
            "number": pull.number,
        },
    )
    pull.reviewed = pull.version
    pull.save(update_fields=["reviewed"])
    return followup


def _complete(task, pull, *, cleanup=False):
    if pull.state != "merged" or task.runs.filter(state__in=ACTIVE).exists():
        raise Conflict("Review a merged pull request after active work finishes.")
    if cleanup and not pull.cleanup_at:
        if task.workspace_mode != Task.WorkspaceMode.WORKTREE:
            raise Conflict("Only a recognized isolated worktree can be removed.")
        try:
            path = checked_workspace(task)
            if git(path, "status", "--porcelain", "--untracked-files=all"):
                raise Conflict("Commit or save local changes before removing the worktree.")
            if git(path, "rev-parse", "HEAD") != pull.head_sha:
                raise Conflict("The local branch contains work beyond the merged pull request.")
            git(task.repository.path, "worktree", "remove", "--", str(path))
        except ValueError as error:
            raise Conflict("Git could not remove the recognized task worktree.") from error
        task.workspace_path = ""
        pull.cleanup_at = timezone.now()
    if not task.completed_at:
        task.completed_at = timezone.now()
        pull.completed_from_merge = True
    task.revision += 1
    task.save(update_fields=["workspace_path", "completed_at", "revision"])
    pull.reviewed = pull.version
    pull.save(update_fields=["reviewed", "completed_from_merge", "cleanup_at"])


class GitHubPullRequestView(LocalView):
    def get(self, request, pk):
        task = get_object_or_404(Task.objects.select_related("github_pull", "project"), pk=pk)
        return Response(_with_details(task))

    def post(self, request, pk):
        class Action(serializers.Serializer):
            action = serializers.ChoiceField(choices=["link", "followup", "complete"])
            revision = serializers.IntegerField(min_value=0)
            version = serializers.CharField(max_length=64, required=False)
            check_id = serializers.CharField(max_length=24, required=False)
            url = serializers.CharField(max_length=2048, required=False)
            cleanup = serializers.BooleanField(default=False)

        serializer = Action(data=request.data)
        serializer.is_valid(raise_exception=True)
        options = serializer.validated_data
        task = get_object_or_404(
            Task.objects.select_related("project"), pk=pk, archived_at__isnull=True
        )
        if task.revision != options["revision"]:
            raise Conflict("The task changed. Review its current GitHub state.")
        if options["action"] == "link":
            _link(task, options.get("url", ""))
            task.refresh_from_db()
            return Response(_with_details(task))
        with ExitStack() as stack:
            if options["cleanup"]:
                try:
                    stack.enter_context(WorkerLock(f"publish-{task.pk}"))
                except RuntimeError as error:
                    raise Conflict(
                        "Wait for publication before cleaning up the worktree."
                    ) from error
            with transaction.atomic():
                task.refresh_from_db()
                pull = get_object_or_404(GitHubPullRequest, task=task)
                if pull.version != options.get("version") or task.revision != options["revision"]:
                    raise Conflict("Refresh the task and review the current pull request.")
                if PullRequestPublication.objects.filter(task=task, active=True).exists():
                    raise Conflict("Wait for the active publication before continuing.")
                if options["action"] == "followup":
                    followup = _followup(task, pull, options.get("check_id"))
                    return Response({"followup_id": str(followup.pk)})
                _complete(task, pull, cleanup=options["cleanup"])
        return Response(TaskSerializer(task).data)
