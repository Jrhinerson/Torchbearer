from threading import Event

import pytest
from projects.clone_worker import CloneWorker
from tasks.models import AgentRun, Task
from tasks.worker import Worker

from .desktop import DesktopApplication


@pytest.mark.django_db(transaction=True)
def test_update_reservation_waits_for_running_work_and_preserves_the_queue():
    paused = Event()
    app = DesktopApplication(None, b"desktop-key", paused)
    task = Task.objects.create(title="Task")
    run = AgentRun.objects.create(task=task, sequence=1, state=AgentRun.State.RUNNING)

    def request(method, key):
        statuses = []
        app(
            {
                "PATH_INFO": "/desktop/reserve-update/",
                "REQUEST_METHOD": method,
                "HTTP_X_TORCHBEARER_UPDATE": key,
            },
            lambda status, headers: statuses.append(status),
        )
        return statuses[0]

    assert request("POST", "wrong-key") == "403 Forbidden"
    assert request("POST", "desktop-key") == "409 Conflict"
    assert not paused.is_set()

    AgentRun.objects.filter(pk=run.pk).update(state=AgentRun.State.QUEUED)
    assert request("POST", "desktop-key") == "204 No Content"
    assert paused.is_set()
    assert Worker(paused=paused).claim() is None
    assert CloneWorker(paused=paused).claim() is None
    run.refresh_from_db()
    assert run.state == AgentRun.State.QUEUED

    assert request("DELETE", "desktop-key") == "204 No Content"
    assert not paused.is_set()
