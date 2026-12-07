"""Task-scoped image copies and validated worktree file references."""

import base64
from pathlib import Path

from django.db import transaction
from rest_framework.exceptions import ValidationError

from .models import ConversationAttachment
from .workspaces import checked_workspace


def image_kind(data):
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "image/webp"
    raise ValidationError("Choose a PNG, JPEG, or WebP image.")


def checked_file(task, name):
    if not task.workspace_path:
        raise ValidationError("Start this task before referencing workspace files.")
    try:
        workspace = checked_workspace(task)
        relative = Path(name)
        path = (workspace / relative).resolve()
        if relative.is_absolute() or not path.is_relative_to(workspace) or not path.is_file():
            raise ValueError()
    except (OSError, RuntimeError, ValueError) as error:
        raise ValidationError("Choose a file inside this task workspace.") from error
    return path.relative_to(workspace).as_posix()


def metadata(item):
    return {"id": str(item.pk), "name": item.name, "mime": item.mime}


def add_attachment(task, name, image):
    if not image:
        return add(task, checked_file(task, name), "", b"")
    try:
        data = base64.b64decode(image, validate=True)
    except ValueError as error:
        raise ValidationError("The image data could not be read.") from error
    if len(data) > 320 * 1024:
        raise ValidationError("Choose an image smaller than 320 KiB.")
    filename = name.replace("\\", "/").rsplit("/", 1)[-1]
    return add(task, filename or "Image", image_kind(data), data)


@transaction.atomic
def add(task, name, mime, data):
    if (
        ConversationAttachment.objects.filter(
            task=task, run__isnull=True, queued_input__isnull=True
        ).count()
        >= 20
    ):
        raise ValidationError("Remove unused attachments before adding another.")
    return ConversationAttachment.objects.create(task=task, name=name, mime=mime, payload=data)


def bind_attachments(task_id, identifiers, **target):
    if not identifiers:
        return
    if len(identifiers) > 4:
        raise ValidationError("Choose up to four attachments.")
    attached = ConversationAttachment.objects.filter(
        pk__in=identifiers, task_id=task_id, run__isnull=True, queued_input__isnull=True
    ).update(**target)
    if attached != len(identifiers):
        raise ValidationError("An attachment was already used or is unavailable for this task.")


def attachment_context(run):
    return [
        {
            "name": item.name if item.mime else checked_file(run.task, item.name),
            "kind": "image" if item.mime else "workspace_file",
        }
        for item in run.attachments.defer("payload")
    ]


def images_for_turn(run):
    return [
        {"type": "image", "mimeType": item.mime, "data": base64.b64encode(item.payload).decode()}
        for item in run.attachments.exclude(mime="")
    ]
