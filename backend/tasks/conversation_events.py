"""Bounded replay for live conversation updates from the worker process."""

import json
import threading
import time

from django.db import connection, transaction

from .models import AgentRun, ConversationEvent

RETAINED_EVENTS = 160
TEXT_LIMIT = 24000
# Bound the conversation streams independently of board streams and normal actions.
STREAM_SLOTS = threading.BoundedSemaphore(2)


def publish(run, kind, data=None):
    ConversationEvent.objects.create(task_id=run.task_id, run_id=run.pk, kind=kind, data=data or {})
    events = ConversationEvent.objects.filter(task_id=run.task_id)
    cutoff = events.order_by("-id").values_list("id", flat=True)[
        RETAINED_EVENTS - 1 : RETAINED_EVENTS
    ]
    if ids := list(cutoff):
        events.filter(id__lt=ids[0]).delete()


def publish_text(run, text):
    # A final structured workflow report is rendered separately from live prose.
    text = text.strip()
    if not text or text.startswith(("{", "```json")):
        return
    text = text[:TEXT_LIMIT]
    with transaction.atomic():
        updated = AgentRun.objects.filter(pk=run.pk, state="running").exclude(live_text=text)
        if updated.update(live_text=text):
            publish(run, "reply", {"text": text})


@transaction.atomic
def publish_activity(run, activity):
    updated = AgentRun.objects.filter(pk=run.pk, state="running").exclude(activity=activity)
    if updated.update(activity=activity):
        publish(run, "activity", {"activity": activity})


def stream(task_id, after):
    if not STREAM_SLOTS.acquire(blocking=False):
        yield "retry: 2000\n\n"
        return
    try:
        yield "retry: 600\n\n"
        events = ConversationEvent.objects.filter(task_id=task_id).order_by("id")
        earliest = events.values_list("id", flat=True).first()
        if earliest is not None and after < earliest:
            yield f"id: {earliest - 1}\nevent: snapshot\ndata: {{}}\n\n"
            after = earliest - 1
        deadline = time.monotonic() + 12
        while time.monotonic() < deadline:
            batch = list(events.filter(id__gt=after)[:24])
            for item in batch:
                after = item.id
                payload = json.dumps({"run": str(item.run_id), **item.data})
                yield f"id: {after}\nevent: {item.kind}\ndata: {payload}\n\n"
            if not batch:
                time.sleep(0.16)
    finally:
        connection.close()
        STREAM_SLOTS.release()
