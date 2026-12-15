"""Persist provider questions and approval requests while a turn is alive."""

from uuid import uuid4

from django.db import transaction
from rest_framework.exceptions import ValidationError

from .conversation_events import publish
from .models import AgentRun, ConversationRequest


def present(item):
    return {
        "id": str(item.pk),
        "run": str(item.run_id),
        "kind": item.kind,
        "title": item.title,
        "detail": item.detail,
        "fields": item.fields,
        "expired": item.expired,
        "answered": item.answer is not None,
    }


def requests_for(task):
    return [
        present(item)
        for item in reversed(
            list(
                ConversationRequest.objects.filter(run__task=task).order_by("-created_at", "-id")[
                    :64
                ]
            )
        )
    ]


@transaction.atomic
def ask(run, kind, title, detail, fields):
    if ConversationRequest.objects.filter(run=run).count() >= 24:
        return None
    item = ConversationRequest.objects.create(
        run=run, kind=kind, title=title[:200], detail=detail[:4000], fields=fields[:12]
    )
    publish(run, "interaction")
    return item


@transaction.atomic
def answer_request(task, identifier, answers, instructions=""):
    from .workflow import Conflict

    item = (
        ConversationRequest.objects.select_related("run")
        .filter(pk=identifier, run__task=task)
        .first()
    )
    if not item:
        raise Conflict("This request is unavailable.")
    if item.answer is not None:
        if item.answer == answers:
            return item
        raise Conflict("This request has already been answered.")
    if item.expired or item.run.state != AgentRun.State.RUNNING or item.run.cancel_requested:
        raise Conflict("This turn has ended. The request is no longer active.")
    if not isinstance(answers, dict) or set(answers) != {field["id"] for field in item.fields}:
        raise ValidationError("Answer every question before continuing.")
    for field in item.fields:
        value = answers[field["id"]]
        if not isinstance(value, str) or not value.strip() or len(value) > 2000:
            raise ValidationError("Provide a valid answer for each question.")
        choices = field.get("options") or []
        if (
            choices
            and not field.get("free_text")
            and value not in {option["id"] for option in choices}
        ):
            raise ValidationError("Choose one of the available answers.")
    if instructions:
        if item.kind != "question":
            raise ValidationError("Instructions can only accompany a question.")
        from .conversation_inputs import submit_input

        submit_input(task, id=uuid4(), run=item.run_id, kind="queue", text=instructions)
    item.answer = answers
    item.save(update_fields=["answer"])
    publish(item.run, "interaction")
    return item


def expire(run):
    ConversationRequest.objects.filter(run=run, answer__isnull=True, expired=False).update(
        expired=True
    )
