from rest_framework import serializers
from tasks.routing import FRONTIER_AGENTS, Approach
from workflows.models import WorkflowDefinition, WorkType

from .emblems import project_emblem
from .identity import path_key
from .models import (
    DEFAULT_PROJECT_COLOR,
    DEFAULT_PROJECT_ICON,
    PROJECT_COLORS,
    PROJECT_ICONS,
    Project,
    ProjectOperation,
)
from .registry import register_project
from .services import clone_repository, resolve_folder, validate_git_url


class ProjectSerializer(serializers.ModelSerializer):
    archived = serializers.BooleanField(source="removed", read_only=True)
    emblem = serializers.SerializerMethodField()

    class Meta:
        model = Project
        fields = [
            "id",
            "name",
            "path",
            "archived",
            "removed",
            "archived_at",
            "pinned_at",
            "revision",
            "created_at",
            "updated_at",
            "default_routing_mode",
            "default_frontier_agent",
            "default_work_type",
            "github_repository",
            "github_repository_id",
            "github_project_node",
            "github_base_branch",
            "github_workflow",
            "github_branch_pattern",
            "github_refresh_issues",
            "github_default_source",
            "icon",
            "color",
            "emblem",
        ]
        read_only_fields = fields

    def get_emblem(self, project):
        if (project.icon, project.color) == (DEFAULT_PROJECT_ICON, DEFAULT_PROJECT_COLOR):
            return project_emblem(project.name)
        return None


class ProjectUpdateSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=200, required=False)
    pinned = serializers.BooleanField(required=False)
    archive = serializers.BooleanField(required=False)
    removed = serializers.BooleanField(required=False)
    revision = serializers.IntegerField(min_value=0, required=False)
    default_routing_mode = serializers.ChoiceField(
        choices=Approach.choices, allow_null=True, required=False
    )
    default_frontier_agent = serializers.ChoiceField(
        choices=FRONTIER_AGENTS, allow_null=True, required=False
    )
    default_work_type = serializers.PrimaryKeyRelatedField(
        queryset=WorkType.objects.all(), allow_null=True, required=False
    )
    icon = serializers.ChoiceField(choices=PROJECT_ICONS, required=False)
    color = serializers.ChoiceField(choices=PROJECT_COLORS, required=False)
    github_repository = serializers.CharField(max_length=512, allow_blank=True, required=False)
    github_project_node = serializers.RegexField(
        r"\A[A-Za-z0-9_+=/-]{1,255}\Z", allow_blank=True, required=False
    )
    github_base_branch = serializers.CharField(max_length=250, allow_blank=True, required=False)
    github_workflow = serializers.PrimaryKeyRelatedField(
        queryset=WorkflowDefinition.objects.all(), allow_null=True, required=False
    )
    github_branch_pattern = serializers.CharField(max_length=180, allow_blank=True, required=False)
    github_refresh_issues = serializers.BooleanField(required=False)
    github_default_source = serializers.BooleanField(required=False)


class AddProjectSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=200, required=False)
    path = serializers.CharField(max_length=4096)
    source = serializers.ChoiceField(choices=["local", "clone"], default="local")
    url = serializers.CharField(max_length=2048, required=False, write_only=True)

    def validate(self, data):
        if data["source"] == "clone":
            if not data.get("url"):
                raise serializers.ValidationError({"url": ["Enter the repository's clone URL."]})
            validate_git_url(data["url"])
        else:
            data["path"] = str(resolve_folder(data["path"]))
        return data

    def create(self, validated_data):
        path = validated_data["path"]
        if validated_data["source"] == "clone":
            if ProjectOperation.objects.filter(destination_key=path_key(path)).exists():
                raise serializers.ValidationError(
                    {"path": ["This path belongs to a background clone."]}
                )
            path = clone_repository(validated_data["url"], path)
        project, self.created = register_project(path, validated_data.get("name"))
        return project
