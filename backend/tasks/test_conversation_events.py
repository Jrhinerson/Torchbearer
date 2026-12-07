import json

import pytest

from .conversation_events import publish_text
from .conversation_requests import answer_request, ask, expire
from .models import AgentRun, Task
from .workflow import Conflict


@pytest.mark.django_db(transaction=True)
def test_stream_replays_live_reply_for_requested_task(client):
    task = Task.objects.create(title="Live conversation")
    run = AgentRun.objects.create(
        task=task, sequence=1, stage="plan", agent="codex", state="running"
    )
    publish_text(run, "Checking the project.")
    response = client.get(f"/api/v1/tasks/{task.pk}/events/", HTTP_ACCEPT="text/event-stream")
    with_response = iter(response.streaming_content)
    try:
        assert response["Content-Type"] == "text/event-stream"
        assert next(with_response).startswith(b"retry:")
        assert b"event: snapshot" in next(with_response)
        frame = next(with_response)
        assert b"event: reply" in frame
        assert json.loads(frame.split(b"data: ")[1]) == {
            "run": str(run.pk),
            "text": "Checking the project.",
        }
    finally:
        response.close()
    run.refresh_from_db()
    assert run.live_text == "Checking the project."


@pytest.mark.django_db
def test_conversation_requests_accept_the_same_answer_once_and_expire():
    task = Task.objects.create(title="Clarify a plan")
    run = AgentRun.objects.create(
        task=task, sequence=1, stage="plan", agent="codex", state="running"
    )
    item = ask(run, "question", "Confirm scope", "", [{"id": "scope", "label": "What scope?"}])
    assert answer_request(task, item.pk, {"scope": "Local"}).pk == item.pk
    assert answer_request(task, item.pk, {"scope": "Local"}).answer == {"scope": "Local"}
    with pytest.raises(Conflict):
        answer_request(task, item.pk, {"scope": "Remote"})
    pending = ask(run, "question", "Confirm scope", "", [{"id": "scope", "label": "What scope?"}])
    expire(run)
    with pytest.raises(Conflict):
        answer_request(task, pending.pk, {"scope": "Local"})
