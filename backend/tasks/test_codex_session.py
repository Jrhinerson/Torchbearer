import json
import sys
from pathlib import Path

import pytest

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
