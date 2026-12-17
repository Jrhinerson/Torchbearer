import uuid

from django.db import models
from django.utils import timezone
from tasks.routing import FRONTIER_AGENTS, Approach

from .identity import path_key


class ProjectQuerySet(models.QuerySet):
    def active(self):
        return self.filter(removed=False, archived_at__isnull=True)


PROJECT_ICONS = ("folder", "code", "book", "tool")
PROJECT_COLORS = ("gold", "blue", "green", "purple")
DEFAULT_PROJECT_ICON = "folder"
DEFAULT_PROJECT_COLOR = "gold"


class Project(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    name = models.CharField(max_length=200)
    path = models.CharField(max_length=4096, unique=True)
    removed = models.BooleanField(default=False)
    archived_at = models.DateTimeField(null=True, blank=True)
    pinned_at = models.DateTimeField(null=True, blank=True)
    revision = models.PositiveIntegerField(default=0)
    path_key = models.CharField(max_length=4096, unique=True, editable=False)
    objects = ProjectQuerySet.as_manager()
    default_routing_mode = models.CharField(
        max_length=20, choices=Approach.choices, null=True, blank=True
    )
    default_frontier_agent = models.CharField(
        max_length=20,
        choices=[(agent, agent.label) for agent in FRONTIER_AGENTS],
        null=True,
        blank=True,
    )
    default_work_type = models.ForeignKey(
        "workflows.WorkType", null=True, blank=True, on_delete=models.SET_NULL
    )
    github_repository = models.CharField(max_length=140, blank=True)
    github_repository_id = models.PositiveBigIntegerField(null=True, blank=True)
    github_project_node = models.CharField(max_length=255, blank=True)
    github_base_branch = models.CharField(max_length=250, blank=True)
    github_workflow = models.ForeignKey(
        "workflows.WorkflowDefinition", null=True, blank=True, on_delete=models.SET_NULL
    )
    github_branch_pattern = models.CharField(max_length=180, blank=True)
    github_refresh_issues = models.BooleanField(default=True)
    github_default_source = models.BooleanField(default=True)
    icon = models.CharField(
        max_length=12,
        choices=[(item, item) for item in PROJECT_ICONS],
        default=DEFAULT_PROJECT_ICON,
    )
    color = models.CharField(
        max_length=12,
        choices=[(item, item) for item in PROJECT_COLORS],
        default=DEFAULT_PROJECT_COLOR,
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["name", "id"]
        constraints = [
            models.CheckConstraint(
                condition=(
                    models.Q(github_repository="", github_repository_id__isnull=True)
                    | (
                        ~models.Q(github_repository="")
                        & models.Q(github_repository_id__isnull=False, github_repository_id__gt=0)
                    )
                ),
                name="verified_project_github_repository",
            ),
            models.CheckConstraint(
                condition=(
                    models.Q(default_routing_mode__isnull=True)
                    | models.Q(default_routing_mode__in=Approach.values)
                )
                & (
                    models.Q(default_frontier_agent__isnull=True)
                    | models.Q(default_frontier_agent__in=FRONTIER_AGENTS)
                )
                & (
                    ~models.Q(default_routing_mode=Approach.LOCAL)
                    | models.Q(default_frontier_agent__isnull=True)
                ),
                name="valid_project_routing_defaults",
            ),
            models.CheckConstraint(
                condition=models.Q(icon__in=PROJECT_ICONS, color__in=PROJECT_COLORS),
                name="valid_project_appearance",
            ),
        ]

    def save(self, *args, **kwargs):
        if not self.path_key:
            self.path_key = path_key(self.path)
        return super().save(*args, **kwargs)

    def __str__(self):
        return self.name


class ProjectOperation(models.Model):
    class State(models.TextChoices):
        QUEUED = "queued"
        RUNNING = "running"
        SUCCEEDED = "succeeded"
        FAILED = "failed"
        CANCELLED = "cancelled"
        INTERRUPTED = "interrupted"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    project = models.OneToOneField(
        Project, on_delete=models.PROTECT, related_name="clone_operation"
    )
    request_key = models.UUIDField(unique=True)
    url = models.CharField(max_length=2048)
    destination_key = models.CharField(max_length=4096)
    requested_path = models.CharField(max_length=4096)
    requested_name = models.CharField(max_length=200, blank=True)
    state = models.CharField(max_length=16, choices=State.choices, default=State.QUEUED)
    attempt = models.PositiveIntegerField(default=1)
    stage = models.CharField(max_length=24, default="queued")
    progress = models.PositiveSmallIntegerField(null=True, blank=True)
    heartbeat = models.DateTimeField(null=True, blank=True)
    last_progress_at = models.DateTimeField(null=True, blank=True)
    cancel_requested = models.BooleanField(default=False)
    staging_identity = models.CharField(max_length=128, blank=True)
    error = models.CharField(max_length=500, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    queued_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(auto_now=True)
    started_at = models.DateTimeField(null=True, blank=True)
    finished_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["destination_key"],
                condition=models.Q(state__in=["queued", "running"]),
                name="one_active_project_clone_per_destination",
            )
        ]

    def finish(self, state, error=""):
        self.state = state
        self.stage = state
        if state == self.State.SUCCEEDED:
            self.progress = 100
        self.error = error
        self.finished_at = timezone.now()
        self.save(
            update_fields=["state", "stage", "progress", "error", "finished_at", "updated_at"]
        )
