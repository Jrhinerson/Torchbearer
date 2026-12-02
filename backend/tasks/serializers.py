from connections.issues import MAX_ISSUE_NUMBER, REPOSITORY_PATTERN
from django.db import transaction
from projects.identity import path_key
from projects.models import Project, ProjectOperation
from projects.serializers import ProjectSerializer
from rest_framework import serializers
from workflows.models import WorkType
from workflows.profiles import LEGACY_SNAPSHOT, snapshot_for, workflow_snapshot

from .git import branch_commit, repository_path
from .models import AgentRun, Decision, Repository, Task
from .routing import (
    FRONTIER_AGENTS,
    NEXT_STAGE,
    Agent,
    Approach,
    Stage,
    SupportStage,
    agent_for,
    validate_routing,
)


class RunSerializer(serializers.ModelSerializer):
    duration_ms = serializers.ReadOnlyField()

    class Meta:
        model = AgentRun
        exclude = ["task"]


class DecisionSerializer(serializers.ModelSerializer):
    class Meta:
        model = Decision
        exclude = ["task"]


class ActionSerializer(serializers.Serializer):
    action = serializers.ChoiceField(
        choices=[
            "start",
            "plan_message",
            "approve",
            "retry",
            "revise",
            "send_back",
            "final_approve",
            "refine",
            "retro",
        ]
    )
    revision = serializers.IntegerField(min_value=0)
    run_id = serializers.UUIDField(required=False)
    fingerprint = serializers.CharField(required=False, allow_blank=True, max_length=64)
    feedback = serializers.CharField(required=False, allow_blank=True, max_length=4000)


class RepositorySerializer(serializers.ModelSerializer):
    class Meta:
        model = Repository
        fields = ["id", "name", "path"]
        read_only_fields = ["id", "name"]
        extra_kwargs = {"path": {"validators": []}}

    def validate_path(self, value):
        try:
            return repository_path(value)
        except ValueError as error:
            raise serializers.ValidationError(str(error)) from error

    def create(self, validated_data):
        from pathlib import Path

        path = validated_data["path"]
        return Repository.objects.get_or_create(path=path, defaults={"name": Path(path).name})[0]


class TaskSerializer(serializers.ModelSerializer):
    workflow_snapshot = serializers.SerializerMethodField()
    github_repository = serializers.RegexField(
        REPOSITORY_PATTERN, max_length=140, allow_blank=True, required=False
    )
    github_issue_number = serializers.IntegerField(
        min_value=1, max_value=MAX_ISSUE_NUMBER, allow_null=True, required=False
    )
    inherit_project_work_type = serializers.BooleanField(write_only=True, required=False)

    def get_workflow_snapshot(self, obj):
        return workflow_snapshot(obj)

    project = ProjectSerializer(read_only=True)
    project_id = serializers.PrimaryKeyRelatedField(
        source="project",
        queryset=Project.objects.active(),
        required=False,
        allow_null=True,
        write_only=True,
    )
    latest_run = serializers.SerializerMethodField()
    stage_agents = serializers.SerializerMethodField()
    next_stage = serializers.SerializerMethodField()

    def get_next_stage(self, obj):
        return NEXT_STAGE.get(obj.status)

    def get_stage_agents(self, obj):
        if obj.routing_mode is None:
            return {}
        return {stage: agent_for(obj, stage) for stage in [*Stage, *SupportStage]}

    def get_latest_run(self, obj):
        if hasattr(obj, "operation_runs"):
            run = next(iter(obj.operation_runs), None)
            return (
                {
                    field: getattr(run, field)
                    for field in (
                        "id",
                        "stage",
                        "agent",
                        "state",
                        "sequence",
                        "error",
                        "cancel_requested",
                    )
                }
                if run
                else None
            )
        return obj.runs.values(
            "id", "stage", "agent", "state", "sequence", "error", "cancel_requested"
        ).first()

    class Meta:
        model = Task
        fields = [
            "id",
            "title",
            "description",
            "github_repository",
            "github_issue_number",
            "work_type",
            "workflow_snapshot",
            "chat_settings",
            "inherit_project_work_type",
            "project",
            "project_id",
            "repository",
            "routing_mode",
            "frontier_agent",
            "stage_agents",
            "next_stage",
            "status",
            "revision",
            "completed_at",
            "latest_run",
            "created_at",
            "updated_at",
            "workspace_mode",
            "base_branch",
            "workspace_path",
            "branch",
            "base_commit",
        ]
        read_only_fields = [
            "chat_settings",
            "workflow_snapshot",
            "id",
            "status",
            "revision",
            "completed_at",
            "created_at",
            "updated_at",
            "workspace_path",
            "branch",
            "base_commit",
        ]
        extra_kwargs = {
            "frontier_agent": {"required": False},
            "work_type": {"required": False, "allow_null": False},
            "base_branch": {"trim_whitespace": False},
        }

    @transaction.atomic
    def create(self, validated_data):
        from copy import deepcopy

        project = validated_data.get("project")
        if project:
            project = Project.objects.active().filter(pk=project.pk).first()
            if not project:
                raise serializers.ValidationError({"project_id": ["Choose an active project."]})
        if (
            validated_data.pop("inherit_project_work_type", False)
            and "work_type" not in validated_data
        ):
            validated_data["work_type"] = (
                project.default_work_type if project else None
            ) or WorkType.objects.get(pk="maintenance")
        work_type = validated_data.get("work_type")
        validated_data["workflow_snapshot"] = deepcopy(LEGACY_SNAPSHOT)
        task = super().create(validated_data)
        if work_type:
            task.workflow_snapshot = snapshot_for(work_type)
            task.save(update_fields=["workflow_snapshot"])
        return task

    def validate(self, data):
        if bool(data.get("github_repository")) != bool(data.get("github_issue_number")):
            raise serializers.ValidationError(
                {"github_issue_number": "Provide both a GitHub repository and issue number."}
            )
        project = data.get("project")
        mode = data.get(
            "routing_mode", (project.default_routing_mode if project else None) or Approach.FRONTIER
        )
        frontier = data.get(
            "frontier_agent",
            None
            if mode == Approach.LOCAL
            else ((project.default_frontier_agent if project else None) or Agent.CODEX),
        )
        try:
            validate_routing(mode, frontier)
        except ValueError as error:
            raise serializers.ValidationError({"routing_mode": str(error)}) from error
        data.update(routing_mode=mode, frontier_agent=frontier)
        if project and "repository" not in data:
            try:
                operation = getattr(project, "clone_operation", None)
                if operation and operation.state != ProjectOperation.State.SUCCEEDED:
                    raise ValueError("The clone has not succeeded.")
                path = repository_path(project.path)
            except ValueError:
                # Ordinary folders are valid projects; execution still needs a Git repository.
                data["repository"] = None
            else:
                data["repository"] = Repository.objects.get_or_create(
                    path=path, defaults={"name": project.name}
                )[0]
        elif "repository" in data:
            repository = data["repository"]
            if project and (not repository or path_key(repository.path) != project.path_key):
                raise serializers.ValidationError(
                    {"repository": ["The repository must match the selected project's folder."]}
                )
            if "project" not in data:
                data["project"] = (
                    Project.objects.active().filter(path_key=path_key(repository.path)).first()
                    if repository
                    else None
                )
        base_branch = data.get("base_branch")
        if base_branch:
            repository = data.get("repository")
            if data.get("workspace_mode") == Task.WorkspaceMode.LOCAL:
                raise serializers.ValidationError(
                    {"base_branch": "A base branch applies only to a new worktree."}
                )
            if not repository:
                raise serializers.ValidationError(
                    {"base_branch": "Choose a Git repository before selecting a base branch."}
                )
            try:
                branch_commit(repository_path(repository.path), base_branch)
            except ValueError as error:
                raise serializers.ValidationError({"base_branch": str(error)}) from error
        return data

    def to_internal_value(self, data):
        # Reject workflow assignments rather than silently accepting an ignored field.
        if (
            isinstance(data, dict)
            and {
                "status",
                "revision",
                "completed_at",
                "latest_run",
                "workspace_path",
                "branch",
                "base_commit",
                "stage_agents",
                "next_stage",
                "workflow_snapshot",
            }
            & data.keys()
        ):
            raise serializers.ValidationError(
                {"status": ["Task status is managed by Torchbearer."]}
            )
        return super().to_internal_value(data)


class TaskSettingsSerializer(serializers.Serializer):
    revision = serializers.IntegerField(min_value=0)
    chat_stage = serializers.ChoiceField(
        choices=[*Stage.values, *SupportStage.values], required=False
    )
    chat_settings = serializers.JSONField(required=False)

    def validate(self, data):
        if ("chat_stage" in data) != ("chat_settings" in data):
            raise serializers.ValidationError("Provide both chat_stage and chat_settings.")
        if "chat_stage" in data and set(data) != {"revision", "chat_stage", "chat_settings"}:
            raise serializers.ValidationError("Save chat preferences separately from task routing.")
        return data

    work_type = serializers.PrimaryKeyRelatedField(
        queryset=WorkType.objects.select_related("assigned_workflow"), required=False
    )
    refresh_workflow = serializers.BooleanField(required=False)
    repository = serializers.PrimaryKeyRelatedField(
        queryset=Repository.objects.all(), required=False, allow_null=True
    )
    routing_mode = serializers.ChoiceField(choices=Approach.choices, required=False)
    frontier_agent = serializers.ChoiceField(
        choices=FRONTIER_AGENTS, required=False, allow_null=True
    )

    def to_internal_value(self, data):
        if not isinstance(data, dict):
            return super().to_internal_value(data)
        if set(data) - self.fields.keys() or not (set(data) - {"revision"}):
            raise serializers.ValidationError(
                "Choose repository or task routing settings to update."
            )
        return super().to_internal_value(data)
