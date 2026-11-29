"""Persistent clone requests and retry rules shared by the API and worker."""

from pathlib import Path

from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from .identity import path_key
from .models import Project, ProjectOperation
from .registry import ProjectConflict, register_project
from .services import resolve_folder, validate_git_url

ACTIVE = (ProjectOperation.State.QUEUED, ProjectOperation.State.RUNNING)
RETRYABLE = (
    ProjectOperation.State.FAILED,
    ProjectOperation.State.CANCELLED,
    ProjectOperation.State.INTERRUPTED,
)


def clone_destination(value):
    try:
        target = Path(value).expanduser()
        if not target.is_absolute() or not target.name or target.name in {".", ".."}:
            raise ValueError
        parent = resolve_folder(str(target.parent))
        final = parent / target.name
        if final.exists() or final.is_symlink() or final.is_junction():
            raise ValidationError(
                {"path": ["Choose a new folder. The destination already exists."]}
            )
        return final
    except OSError, RuntimeError, ValueError:
        raise ValidationError(
            {"path": ["Choose an absolute path with an existing parent."]}
        ) from None


@transaction.atomic
def start_clone(*, url, path, request_key, name=None):
    url = validate_git_url(url)
    if previous := ProjectOperation.objects.filter(request_key=request_key).first():
        if (
            previous.url != url
            or previous.requested_path != path
            or previous.requested_name != (name or "")
        ):
            raise ProjectConflict("This clone request key already belongs to another request.")
        return previous, False
    target = clone_destination(path)
    key = path_key(target)
    if Project.objects.filter(path_key=key).exists():
        raise ProjectConflict(
            "This destination belongs to a saved project. Choose another path or retry its clone."
        )
    project, _ = register_project(target, name)
    operation = ProjectOperation.objects.create(
        project=project,
        request_key=request_key,
        url=url,
        destination_key=key,
        requested_path=path,
        requested_name=name or "",
    )
    return operation, True


@transaction.atomic
def cancel_clone(pk):
    operation = ProjectOperation.objects.get(pk=pk)
    if operation.state == ProjectOperation.State.QUEUED:
        operation.finish(ProjectOperation.State.CANCELLED)
    elif operation.state == ProjectOperation.State.RUNNING and not operation.cancel_requested:
        operation.cancel_requested = True
        operation.save(update_fields=["cancel_requested", "updated_at"])
    return operation


@transaction.atomic
def retry_clone(pk):
    operation = ProjectOperation.objects.select_related("project").get(pk=pk)
    if operation.state not in RETRYABLE or operation.project.removed:
        raise ProjectConflict("This clone cannot be retried in its current state.")
    if operation.staging_identity:
        raise ProjectConflict("The clone worker is still cleaning up. Try again shortly.")
    target = clone_destination(operation.project.path)
    if path_key(target) != operation.destination_key:
        raise ProjectConflict("The destination changed. Choose another folder.")
    operation.attempt += 1
    operation.state = ProjectOperation.State.QUEUED
    operation.cancel_requested = False
    operation.stage = "queued"
    operation.progress = None
    operation.error = ""
    operation.heartbeat = None
    operation.last_progress_at = None
    operation.finished_at = None
    operation.started_at = None
    operation.queued_at = timezone.now()
    operation.save()
    return operation
