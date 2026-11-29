from pathlib import Path

from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import APIException, ValidationError
from tasks.routing import Approach

from .identity import path_key
from .models import Project, ProjectOperation


class ProjectConflict(APIException):
    status_code = 409
    default_detail = "The project changed. Reload it and try again."


@transaction.atomic
def register_project(path, name=None):
    path = str(path)
    project, created = Project.objects.get_or_create(
        path_key=path_key(path),
        defaults={"path": path, "name": name or (Path(path).name or path)[:200]},
    )
    if not created and (project.removed or project.archived_at):
        project.removed = False
        project.archived_at = None
        project.revision += 1
        project.save(update_fields=["removed", "archived_at", "revision", "updated_at"])
    return project, created


@transaction.atomic
def change_project(project_id, *, revision=None, **changes):
    project = Project.objects.get(pk=project_id)
    if revision is not None and project.revision != revision:
        raise ProjectConflict()
    if (
        changes.get("removed")
        and ProjectOperation.objects.filter(
            project=project,
            state__in=(ProjectOperation.State.QUEUED, ProjectOperation.State.RUNNING),
        ).exists()
    ):
        raise ProjectConflict("Cancel the active clone before removing this project.")
    for field in ("pinned", "archive"):
        if field in changes:
            enabled = changes.pop(field)
            attribute = "pinned_at" if field == "pinned" else "archived_at"
            changes[attribute] = (
                (getattr(project, attribute) or timezone.now()) if enabled else None
            )
    if changes.get("removed") or changes.get("removed") is False:
        changes["archived_at"] = None
    mode = changes.get("default_routing_mode", project.default_routing_mode)
    frontier = changes.get("default_frontier_agent", project.default_frontier_agent)
    if mode == Approach.LOCAL and frontier:
        raise ValidationError({"default_frontier_agent": "Local Only uses Pi for all stages."})
    for field, value in changes.items():
        setattr(project, field, value)
    if changes:
        project.revision += 1
        project.save(update_fields=[*changes, "revision", "updated_at"])
    return project
