import base64
import json
import sys
from pathlib import Path
from uuid import uuid4

import pytest

from .conversation_attachments import add_attachment
from .conversation_inputs import submit_input, update_input
from .models import Task
from .worker import Worker
from .workflow import act


@pytest.mark.django_db
def test_app_server_reuses_thread_and_streams_before_review(
    repository, monkeypatch, tmp_path, settings
):
    settings.DATA_DIR = tmp_path / "data"
    fixture = Path(__file__).parent / "fixtures" / "fake_app_server.py"
    monkeypatch.setenv("TORCHBEARER_CODEX_COMMAND", json.dumps([sys.executable, str(fixture)]))
    monkeypatch.setenv("TORCHBEARER_CODEX_TRANSPORT", "session")
    task = Task.objects.create(title="Draft an implementation plan", repository=repository)
    act(task.pk, action="start", revision=task.revision)
    worker = Worker()
    try:
        assert worker.run_once()
        task.refresh_from_db()
        first = task.runs.first()
        assert first.state == "succeeded", first.error
        assert first.result["summary"] == "Turn 1 is ready for review"
        assert first.session.provider_ref == "fixture-thread"
        assert first.live_text == "I’m checking the workspace."
        act(
            task.pk,
            action="plan_message",
            revision=task.revision,
            run_id=first.pk,
            feedback="Keep the scope small.",
        )
        assert worker.run_once()
        second = task.runs.first()
        assert second.state == "succeeded", second.error
        assert second.result["summary"] == "Turn 2 is ready for review"
        assert second.result["details"] == "Keep the scope small."
        assert second.session_id == first.session_id
    finally:
        worker.sessions.close()


@pytest.mark.django_db
def test_queued_follow_up_is_editable_and_dispatched_once(
    repository, monkeypatch, tmp_path, settings
):
    settings.DATA_DIR = tmp_path / "data"
    fixture = Path(__file__).parent / "fixtures" / "fake_app_server.py"
    monkeypatch.setenv("TORCHBEARER_CODEX_COMMAND", json.dumps([sys.executable, str(fixture)]))
    monkeypatch.setenv("TORCHBEARER_CODEX_TRANSPORT", "session")
    task = Task.objects.create(title="Plan a feature", repository=repository)
    act(task.pk, action="start", revision=task.revision)
    first = task.runs.first()
    image = add_attachment(task, "evidence.png", base64.b64encode(b"\x89PNG\r\n\x1a\nfixture"))
    arguments = {
        "id": uuid4(),
        "run": first.pk,
        "kind": "queue",
        "text": "Original follow-up",
        "attachments": [image.pk],
    }
    queued = submit_input(task, **arguments)
    assert submit_input(task, **arguments).pk == queued.pk
    update_input(task, queued.pk, "Keep validation local.")
    worker = Worker()
    try:
        assert worker.run_once()
        assert worker.run_once()
        assert not worker.run_once()
        queued.refresh_from_db()
        assert queued.state == "sent"
        assert task.runs.first().result["details"] == "Keep validation local."
        image.refresh_from_db()
        assert image.run_id == task.runs.first().pk and image.queued_input_id is None
    finally:
        worker.sessions.close()
