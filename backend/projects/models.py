import uuid

from django.db import models
from django.utils import timezone

from .identity import path_key


class ProjectQuerySet(models.QuerySet):
    def active(self):
        return self.filter(removed=False, archived_at__isnull=True)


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
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["name", "id"]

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
