import pytest

from .adapters import RunnerFailure, arguments
from .conftest import csrf
from .models import Task
from .worker import Worker
from .workflow import Conflict, act, update_settings

pytestmark = pytest.mark.django_db


@pytest.fixture
def chat_task(repository, fake_cli, monkeypatch, settings, tmp_path):
    settings.DATA_DIR = tmp_path / "data"
    fake_cli("codex", "echo")
    fake_cli("claude", "echo")
    monkeypatch.setattr(
        "tasks.chat_settings.capabilities",
        lambda *args: {
            "models": [
                {"id": "", "thinking_levels": [], "speeds": ["default"]},
                {
                    "id": "test-model",
                    "thinking_levels": ["high"],
                    "speeds": ["default", "standard", "fast"],
                },
            ],
            "sandboxes": ["default", "read-only", "workspace-write"],
        },
    )
    return Task.objects.create(title="Configurable chat", repository=repository)


def save(task, value, stage="plan"):
    return update_settings(task.id, revision=task.revision, chat_stage=stage, chat_settings=value)


def test_settings_survive_reload_and_run_snapshots_are_independent(chat_task):
    task = save(chat_task, {"agent": "claude", "model": "test-model", "thinking": "high"})
    task = act(task.id, action="start", revision=task.revision)
    run = task.runs.first()
    assert run.agent == "claude"
    assert run.execution_settings["model"] == "test-model"
    assert run.execution_settings["effective_sandbox"] == "read-only"
    assert Worker().run_once()
    run.refresh_from_db()
    assert run.state == "succeeded", run.error
    task.refresh_from_db()
    task = save(task, {"agent": "codex"})
    run.refresh_from_db()
    assert run.execution_settings["agent"] == "claude"
    task = act(
        task.id, action="plan_message", revision=task.revision, run_id=run.id, feedback="Next"
    )
    assert task.runs.first().agent == "codex"
    assert task.runs.first().execution_settings["model"] == ""


@pytest.mark.parametrize(
    "value",
    [
        {"model": "missing"},
        {"model": "test-model", "thinking": "ultra"},
        {"speed": "fast"},
        {"sandbox": "workspace-write"},
        {"sandbox": "danger-full-access"},
        {"unknown": True},
        [],
    ],
)
def test_invalid_settings_are_atomic(chat_task, local_client, value):
    response = local_client.patch(
        f"/api/v1/tasks/{chat_task.id}/",
        {
            "revision": 0,
            "chat_stage": "plan",
            "chat_settings": value,
        },
        format="json",
        **csrf(local_client),
    )
    assert response.status_code == 400
    chat_task.refresh_from_db()
    assert chat_task.revision == 0 and chat_task.chat_settings == {}


def test_active_runs_and_stale_saves_are_rejected(chat_task):
    task = save(chat_task, {"agent": "codex"})
    with pytest.raises(Conflict):
        save(chat_task, {})
    task = act(task.id, action="start", revision=task.revision)
    with pytest.raises(Conflict, match="active work"):
        save(task, {})


def test_reset_restores_routing_and_preferences_are_per_stage(chat_task):
    task = save(chat_task, {"agent": "claude"})
    task = save(task, {"sandbox": "read-only"}, "integrate")
    task = save(task, {})
    assert "plan" not in task.chat_settings
    assert task.chat_settings["integrate"]["sandbox"] == "read-only"


@pytest.mark.parametrize("agent", ["codex", "claude", "pi"])
def test_cli_arguments_apply_model_thinking_and_read_only(agent):
    args = arguments(
        agent,
        "integrate",
        "schema",
        execution_settings={
            "model": "test/model",
            "thinking": "high",
            "sandbox": "read-only",
        },
    )
    assert args[args.index("--model") + 1] == "test/model"
    if agent == "codex":
        assert 'model_reasoning_effort="high"' in args
        assert args[args.index("--sandbox") + 1] == "read-only"
    else:
        assert "high" in args
        assert "bash" not in args[args.index("--tools") + 1].lower()
        assert "edit" not in args[args.index("--tools") + 1].lower()


def test_speed_is_explicit_and_unsafe_sandbox_is_rejected():
    for speed, tier in [("standard", "default"), ("fast", "priority")]:
        assert f'service_tier="{tier}"' in arguments(
            "codex", "plan", "schema", execution_settings={"speed": speed}
        )
    with pytest.raises(RunnerFailure):
        arguments("codex", "plan", "schema", execution_settings={"sandbox": "workspace-write"})


def test_preference_endpoint_keeps_routing_locked(chat_task, local_client):
    chat_task.status = "plan"
    chat_task.save()
    response = local_client.patch(
        f"/api/v1/tasks/{chat_task.id}/",
        {
            "revision": 0,
            "chat_stage": "plan",
            "chat_settings": {"agent": "claude"},
        },
        format="json",
        **csrf(local_client),
    )
    assert response.status_code == 200
    assert response.json()["stage_agents"]["plan"] == "claude"
    assert response.json()["frontier_agent"] == "codex"
