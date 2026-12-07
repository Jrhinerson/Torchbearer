"""Durable user input for active turns and the next turn in a conversation."""

from django.db import transaction
from django.db.models import Exists, OuterRef
from rest_framework.exceptions import ValidationError

from .conversation_attachments import bind_attachments
from .conversation_events import publish
from .models import AgentRun, ConversationInput
from .provider_turns import steering_enabled

ACTIVE_STATES = [AgentRun.State.QUEUED, AgentRun.State.RUNNING]
FOLLOW_UP_ACTION = {"plan": "plan_message", "refine": "refine", "retro": "retro"}


def input_data(item):
    return {
        "id": str(item.pk),
        "run": str(item.target_id),
        "kind": item.kind,
        "state": item.state,
        "text": item.text,
        "error": item.error,
    }


def inputs_for(task):
    recent = (
        ConversationInput.objects.filter(task=task)
        .exclude(kind="queue", state="sent")
        .order_by("-created_at", "-id")[:64]
    )
    return [input_data(item) for item in reversed(list(recent))]


@transaction.atomic
def submit_input(task, *, id, run, kind, text, attachments=()):
    from .workflow import Conflict

    text = text.strip()
    if not text:
        raise ValidationError("Write a message before sending.")
    existing = ConversationInput.objects.filter(pk=id).first()
    if existing:
        if (existing.task_id, existing.target_id, existing.kind, existing.text) != (
            task.pk,
            run,
            kind,
            text,
        ):
            raise Conflict("This message identifier is already in use.")
        return existing
    latest = task.runs.first()
    if not latest or latest.pk != run or latest.state not in ACTIVE_STATES:
        raise Conflict("The turn has changed. Refresh the conversation before sending.")
    if kind == "steer" and (
        attachments
        or latest.state != AgentRun.State.RUNNING
        or not latest.session_id
        or not steering_enabled(latest.agent)
    ):
        raise Conflict("This turn supports queued follow-ups.")
    if ConversationInput.objects.filter(task=task, state__in=["pending", "sending"]).count() >= 12:
        raise Conflict("Send or remove an existing follow-up before adding another.")
    item = ConversationInput.objects.create(pk=id, task=task, target=latest, kind=kind, text=text)
    bind_attachments(task.pk, attachments, queued_input=item)
    publish(latest, "interaction")
    return item


@transaction.atomic
def update_input(task, identifier, text):
    from .workflow import Conflict

    item = (
        ConversationInput.objects.select_related("target").filter(pk=identifier, task=task).first()
    )
    if not item or item.state not in {"pending", "failed"}:
        raise Conflict("This message has already been delivered or removed.")
    if text is None:
        item.delete()
    elif item.kind == "queue" and item.state == "pending":
        item.text = text
        item.save(update_fields=["text"])
    else:
        raise Conflict("Copy this message into the composer to send it again.")
    publish(item.target, "interaction")


@transaction.atomic
def take_steer(run):
    item = ConversationInput.objects.filter(target=run, kind="steer", state="pending").first()
    if item:
        item.state = "sending"
        item.save(update_fields=["state"])
        publish(run, "interaction")
    return item


@transaction.atomic
def finish_steer(item, error=""):
    ConversationInput.objects.filter(pk=item.pk, state="sending").update(
        state="failed" if error else "sent", error=error[:500]
    )
    publish(item.target, "interaction")


@transaction.atomic
def abandon_steers(run):
    ConversationInput.objects.filter(
        target=run, kind="steer", state__in=["pending", "sending"]
    ).update(state="failed", error="This turn ended before the instruction was confirmed.")


def dispatch_follow_ups(paused):
    from .workflow import Conflict, act

    if paused.is_set():
        return
    active = AgentRun.objects.filter(task_id=OuterRef("task_id"), state__in=ACTIVE_STATES)
    pending = (
        ConversationInput.objects.filter(kind="queue", state="pending")
        .annotate(task_active=Exists(active))
        .filter(task_active=False)
        .select_related("task", "target")[:16]
    )
    for item in pending:
        task, target = item.task, item.target
        latest = task.runs.first()
        if latest and latest.state in ACTIVE_STATES:
            continue
        if (
            not latest
            or latest.stage != target.stage
            or latest.agent != target.agent
            or task.runs.filter(sequence__gt=target.sequence).exclude(stage=target.stage).exists()
            or (
                latest.state != AgentRun.State.SUCCEEDED
                and latest.result.get("outcome") != "blocked"
            )
        ):
            ConversationInput.objects.filter(pk=item.pk, state="pending").update(
                state="failed", error="The stage changed or the previous turn did not finish."
            )
            publish(target, "interaction")
            continue
        try:
            act(
                task.pk,
                action=FOLLOW_UP_ACTION.get(latest.stage, "revise"),
                revision=task.revision,
                run_id=latest.pk,
                feedback=item.text,
                queued_input=item.pk,
            )
        except Conflict, ValidationError:
            # A stale operation stays visible instead of being submitted against different work.
            ConversationInput.objects.filter(pk=item.pk, state="pending", text=item.text).update(
                state="failed",
                error="The conversation changed. Review this message before sending.",
            )
            publish(target, "interaction")
