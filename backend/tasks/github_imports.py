"""Verify imported context and resolve it to one local task."""

from connections.connection import ReconnectRequired, github
from connections.issues import MAX_ISSUE_NUMBER, REPOSITORY_PATTERN, read_issue
from django.db import transaction
from django.db.models import Q
from projects.github import match_projects, repository_identity
from projects.models import Project
from rest_framework import serializers
from rest_framework.response import Response
from workflows.models import WorkflowDefinition

from .models import Task
from .serializers import TaskSerializer
from .views import LocalView
from .workflow import Conflict, act


class IssueImportSerializer(serializers.Serializer):
    repository = serializers.RegexField(REPOSITORY_PATTERN, max_length=140)
    number = serializers.IntegerField(min_value=1, max_value=MAX_ISSUE_NUMBER)
    account_id = serializers.IntegerField(min_value=1)
    project_id = serializers.UUIDField(required=False, allow_null=True)
    work_type = serializers.SlugField(max_length=80, required=False)
    workflow = serializers.PrimaryKeyRelatedField(
        queryset=WorkflowDefinition.objects.all(), required=False
    )
    base_branch = serializers.CharField(max_length=250, required=False)
    start = serializers.BooleanField(default=False)


def _verified_issue(repository, number, account_id):
    def fetch(client, token, connection):
        if connection.account_id != account_id:
            raise ReconnectRequired("Choose issues using the currently linked GitHub account.")
        name, repository_id = repository_identity(client, token, repository)
        issue = read_issue(client, token, name, number)
        return issue, repository_id, connection

    return github.repository_query(fetch)


@transaction.atomic
def _save_issue(issue, repository_id, connection, options):
    github._check_current(connection)
    number = issue["number"]
    repository = issue["repository"]
    issue_id = int(issue["id"])
    key = f"{repository.casefold()}#{number}"
    task = Task.objects.filter(Q(github_issue_id=issue_id) | Q(github_issue_key=key)).first()
    if task:
        if not task.github_issue_id:
            task.github_issue_id = issue_id
            task.github_issue_snapshot = issue
            task.save(update_fields=["github_issue_id", "github_issue_snapshot"])
        return task, False

    active = Project.objects.active()
    if "project_id" in options:
        project_id = options["project_id"]
    else:
        matches = match_projects(active, repository, repository_id)
        if len(matches) > 1:
            raise serializers.ValidationError({"project_id": "Choose a matching local project."})
        project_id = matches[0].pk if matches else None
    serializer = TaskSerializer(
        data={
            "title": issue["title"],
            "description": issue["body"],
            "github_repository": repository,
            "github_issue_number": number,
            "project_id": project_id,
            "inherit_project_work_type": True,
            **{key: options[key] for key in ("work_type", "base_branch") if key in options},
        },
        context={"github_workflow": options.get("workflow")},
    )
    serializer.is_valid(raise_exception=True)
    return serializer.save(github_issue_id=issue_id, github_issue_snapshot=issue), True


class IssueImportView(LocalView):
    def post(self, request):
        data = IssueImportSerializer(data=request.data)
        data.is_valid(raise_exception=True)
        options = data.validated_data
        issue, repository_id, connection = _verified_issue(
            options["repository"], options["number"], options["account_id"]
        )
        task, created = _save_issue(issue, repository_id, connection, options)
        start_error = ""
        if options["start"] and task.status == Task.Status.BACKLOG:
            try:
                task = act(task.pk, action="start", revision=task.revision)
            except Conflict as error:
                start_error = str(error.detail)
        return Response(
            {"task": TaskSerializer(task).data, "created": created, "start_error": start_error},
            status=201 if created else 200,
        )
