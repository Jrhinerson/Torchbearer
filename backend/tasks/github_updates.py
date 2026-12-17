"""Refresh linked issues and apply explicit local review actions."""

import hashlib
import json

from connections.api import GitHubRequestError
from connections.connection import github
from connections.issues import parse_issue_url, read_issue
from django.db import transaction
from django.db.models import F, Max, Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import serializers
from rest_framework.response import Response

from .github_checks import refresh_pull
from .github_imports import _verified_issue
from .models import GitHubPullRequest, PullRequestPublication, Task
from .operations import filtered
from .serializers import TaskSerializer
from .views import LocalView
from .workflow import ACTIVE, Conflict, act


def digest(issue):
    content = {key: issue.get(key) for key in ("title", "body", "state", "comments")}
    content["comments"] = content["comments"] or []
    content["state"] = content["state"] or "open"
    return hashlib.sha256(json.dumps(content, sort_keys=True).encode()).hexdigest()


def _latest_issue(client, token, task):
    repository, number = task.github_repository, task.github_issue_number
    issue = read_issue(client, token, repository, number)
    if task.github_issue_id and task.github_issue_id != int(issue["id"]):
        raise GitHubRequestError("This issue link changed on GitHub. Verify the replacement issue.")
    if count := issue.pop("comment_count", 0):
        comments = client.repository_json(
            f"/repos/{repository}/issues/{number}/comments?per_page=20&page={(count + 19) // 20}",
            token,
            listing=True,
        )
        issue["comments"] = [
            {
                "id": str(comment["id"]),
                "body": comment["body"][:2000],
                "author": str((comment.get("user") or {}).get("login", ""))[:39],
            }
            for comment in comments
            if isinstance(comment, dict)
            and type(comment.get("id")) is int
            and isinstance(comment.get("body"), str)
        ]
    return issue


def _linked(params):
    return filtered(
        Task.objects.filter(archived_at__isnull=True)
        .filter(
            Q(github_issue_number__isnull=False) & ~Q(github_repository="")
            | Q(github_pull__isnull=False)
        )
        .select_related("project", "github_pull"),
        params,
    )[0]


def _updates(queryset):
    return queryset.filter(
        (~Q(github_issue_version="") & ~Q(github_issue_version=F("github_issue_reviewed")))
        | (
            Q(github_pull__isnull=False)
            & ~Q(github_pull__version="")
            & ~Q(github_pull__version=F("github_pull__reviewed"))
        )
    )


def _refresh(queryset):
    tasks = list(queryset)

    def fetch(client, token, connection):
        results = []
        pull_results = []
        errors = []
        for task in tasks:
            if task.github_issue_number and (
                not task.project or task.project.github_refresh_issues
            ):
                try:
                    results.append((task, _latest_issue(client, token, task)))
                except GitHubRequestError as error:
                    if error.code == "unauthorized":
                        raise
                    errors.append(f"{task.github_repository}#{task.github_issue_number}: {error}")
                    if error.code == "rate_limited":
                        break
            if pull := getattr(task, "github_pull", None):
                try:
                    pull_results.append((pull, refresh_pull(client, token, pull)))
                except GitHubRequestError as error:
                    if error.code == "unauthorized":
                        raise
                    errors.append(f"{pull.repository} PR #{pull.number}: {error}")
                    if error.code == "rate_limited":
                        break
        return results, pull_results, errors, connection

    results, pull_results, errors, connection = github.repository_query(fetch)
    with transaction.atomic():
        github._check_current(connection)
        for task, issue in results:
            baseline = task.github_issue_snapshot or {"title": task.title, "body": task.description}
            Task.objects.filter(
                pk=task.pk,
                github_repository=task.github_repository,
                github_issue_number=task.github_issue_number,
                github_refreshed_at=task.github_refreshed_at,
                github_issue_reviewed=task.github_issue_reviewed,
                archived_at__isnull=True,
            ).update(
                github_issue_current=issue,
                github_issue_version=digest(issue),
                github_issue_reviewed=task.github_issue_reviewed or digest(baseline),
                github_refreshed_at=timezone.now(),
            )
        for pull, values in pull_results:
            GitHubPullRequest.objects.filter(
                pk=pull.pk, refreshed_at=pull.refreshed_at, task__archived_at__isnull=True
            ).update(**values)
    return errors


class GitHubUpdatesView(LocalView):
    @staticmethod
    def payload(queryset, errors=()):
        dates = queryset.aggregate(
            issue=Max("github_refreshed_at"), pull=Max("github_pull__refreshed_at")
        )
        return {
            "tasks": TaskSerializer(_updates(queryset), many=True).data,
            "linked": queryset.count(),
            "refreshed_at": max((value for value in dates.values() if value), default=None),
            "errors": errors,
        }

    def get(self, request):
        return Response(self.payload(_linked(request.query_params)))

    def post(self, request):
        queryset = _linked(request.query_params)
        return Response(self.payload(queryset, _refresh(queryset)))


class GitHubIssueReviewView(LocalView):
    def post(self, request, pk):
        class Review(serializers.Serializer):
            action = serializers.ChoiceField(choices=["review", "revise", "relink", "archive"])
            revision = serializers.IntegerField(min_value=0)
            version = serializers.CharField(max_length=64)
            instructions = serializers.CharField(max_length=4000, required=False)
            include_context = serializers.BooleanField(default=False)
            url = serializers.CharField(max_length=2048, required=False)
            account_id = serializers.IntegerField(min_value=1, required=False)

        serializer = Review(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        replacement = None
        if data["action"] == "relink":
            source = parse_issue_url(data.get("url", ""))
            if not source or not data.get("account_id"):
                raise serializers.ValidationError("Enter a verified replacement issue URL.")
            replacement, _, connection = _verified_issue(*source, data["account_id"])

        with transaction.atomic():
            task = get_object_or_404(Task, pk=pk, archived_at__isnull=True)
            if task.revision != data["revision"] or task.github_issue_version != data["version"]:
                raise Conflict("The task or GitHub update changed. Reload and review it again.")
            action = data["action"]
            if (
                action in {"archive", "relink"}
                and PullRequestPublication.objects.filter(task=task, active=True).exists()
            ):
                raise Conflict("Wait for publication before changing the issue link.")
            if action == "revise":
                run = task.runs.first()
                task = act(
                    task.pk,
                    action="revise" if task.status != "final_approval" else "send_back",
                    revision=task.revision,
                    run_id=run.pk if run else None,
                    feedback=data.get("instructions", ""),
                    github_context=task.github_issue_current if data["include_context"] else None,
                )
            if action == "archive":
                if task.runs.filter(state__in=ACTIVE).exists():
                    raise Conflict("Wait for active work to finish before archiving.")
                task.archived_at = timezone.now()
            if replacement:
                github._check_current(connection)
                key = f"{replacement['repository'].casefold()}#{replacement['number']}"
                issue_id = int(replacement["id"])
                if (
                    Task.objects.exclude(pk=pk)
                    .filter(Q(github_issue_key=key) | Q(github_issue_id=issue_id))
                    .exists()
                ):
                    raise Conflict("This issue is already linked to another task.")
                task.github_repository = replacement["repository"]
                task.github_issue_number = replacement["number"]
                task.github_issue_key = key
                task.github_issue_id = issue_id
                task.github_issue_snapshot = task.github_issue_current = replacement
                task.github_issue_version = digest(replacement)
            task.github_issue_reviewed = task.github_issue_version
            task.revision += 1
            task.save()
        return Response(TaskSerializer(task).data)
