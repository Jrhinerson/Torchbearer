"""Bounded, cross-process notification of changes committed to the local board."""

import json
import threading
import time

from django.db import connection

from .models import OperationsChange

STREAM_SLOTS = threading.BoundedSemaphore(2)
REPLAY_BATCH = 128


def version():
    return OperationsChange.objects.order_by("-id").values_list("id", flat=True).first() or 0


def changed_tasks(after, through):
    """Return the task IDs in a complete replay, or request a fresh snapshot."""
    if after == through:
        return set()
    if after > through:
        return None
    changes = list(
        OperationsChange.objects.filter(id__gt=after, id__lte=through)
        .order_by("id")
        .values_list("id", "task_id")[: REPLAY_BATCH + 1]
    )
    if len(changes) != through - after or len(changes) > REPLAY_BATCH:
        return None
    identifiers = {task for _, task in changes}
    return identifiers if None not in identifiers else None


def event(cursor, *, changes=(), reset=False):
    data = json.dumps({"changes": changes, "reset": reset}, default=str)
    return f"id: {cursor}\nevent: change\ndata: {data}\n\n"


def stream(after):
    if not STREAM_SLOTS.acquire(blocking=False):
        yield "retry: 2000\n\n"
        return
    try:
        yield "retry: 500\n\n"
        newest = version()
        oldest = OperationsChange.objects.order_by("id").values_list("id", flat=True).first()
        if after > newest or (oldest is not None and after < oldest - 1):
            yield event(newest, reset=True)
            after = newest
        expiry = time.monotonic() + 30
        last_output = time.monotonic()
        while time.monotonic() < expiry:
            rows = list(
                OperationsChange.objects.filter(id__gt=after)
                .order_by("id")
                .values_list("id", "task_id", "deleted")[: REPLAY_BATCH + 1]
            )
            if rows:
                reset = len(rows) > REPLAY_BATCH or rows[0][0] > after + 1
                after = version() if reset else rows[-1][0]
                changes = [] if reset else [(task_id, deleted) for _, task_id, deleted in rows]
                yield event(after, changes=changes, reset=reset)
                last_output = time.monotonic()
            elif time.monotonic() - last_output >= 1:
                yield ": keepalive\n\n"
                last_output = time.monotonic()
            else:
                time.sleep(0.04)
    finally:
        connection.close()
        STREAM_SLOTS.release()
