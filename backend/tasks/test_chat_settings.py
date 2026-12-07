import json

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
    assert run.execution_settings["transport"] == "legacy"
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


def test_legacy_task_requires_routing_before_chat_settings(chat_task):
    chat_task.routing_mode = None
    chat_task.frontier_agent = None
    chat_task.save()
    with pytest.raises(Conflict, match="Choose task routing"):
        save(chat_task, {"agent": "codex"})


def test_handoffs_and_send_back_use_the_target_stages_preferences(chat_task):
    task = save(chat_task, {"agent": "claude"})
    task = save(task, {"model": "test-model", "thinking": "high"}, "integrate")
    task = act(task.id, action="start", revision=task.revision)
    assert Worker().run_once()
    task.refresh_from_db()
    plan = task.runs.first()
    task = act(
        task.id,
        action="approve",
        revision=task.revision,
        run_id=plan.id,
        fingerprint=plan.review_fingerprint,
    )
    implementation = task.runs.first()
    assert implementation.agent == "codex"
    assert implementation.execution_settings["model"] == "test-model"
    assert implementation.execution_settings["effective_sandbox"] == "workspace-write"
    assert Worker().run_once()
    task.refresh_from_db()
    task = act(
        task.id,
        action="send_back",
        revision=task.revision,
        run_id=implementation.id,
        feedback="Clarify the plan",
    )
    returned = task.runs.first()
    assert returned.stage == "plan" and returned.agent == "claude"
    assert returned.execution_settings["model"] == ""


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


def test_worker_launches_captured_settings_and_retry_uses_new_preferences(chat_task, fake_cli):
    fake_cli("codex", "settings")
    task = save(chat_task, {"model": "test-model", "thinking": "high", "speed": "fast"})
    task = act(task.id, action="start", revision=task.revision)
    assert Worker().run_once()
    first = task.runs.first()
    assert first.state == "succeeded", first.error
    args = json.loads(first.result["details"])["arguments"]
    assert args[args.index("--model") + 1] == "test-model"
    assert 'model_reasoning_effort="high"' in args
    assert 'service_tier="priority"' in args
    # Failed attempts may be retried with a new preference, retaining prior evidence.
    first.state = "failed"
    first.save(update_fields=["state"])
    task.refresh_from_db()
    task = save(task, {"model": "test-model", "speed": "standard"})
    task = act(task.id, action="retry", revision=task.revision, run_id=first.id)
    assert Worker().run_once()
    second = task.runs.first()
    assert second.state == "succeeded", second.error
    assert 'service_tier="default"' in json.loads(second.result["details"])["arguments"]
    first.refresh_from_db()
    assert first.execution_settings["speed"] == "fast"


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize(
    "source",
    [
        "0014_task_workspace_choice",
        "0015_agentrun_execution_settings_task_chat_settings",
        "0016_agentrun_usage",
    ],
)
def test_chat_settings_migration_preserves_existing_attempts(source):
    from django.db import connection
    from django.db.migrations.executor import MigrationExecutor

    executor = MigrationExecutor(connection)
    latest = executor.loader.graph.leaf_nodes()
    baseline = [("tasks", "0014_task_workspace_choice")]
    old = [("tasks", source)]
    try:
        executor.migrate(baseline)
        executor = MigrationExecutor(connection)
        executor.migrate(old)
        apps = executor.loader.project_state(old).apps
        preferences = (
            {"plan": {"model": "preserved-model"}} if "execution_settings" in source else {}
        )
        execution = {"model": "preserved-model"} if preferences else {}
        activity = [{"id": "preserved-tool"}] if source == "0016_agentrun_usage" else []
        usage = {"input_tokens": 123} if activity else None
        task = apps.get_model("tasks", "Task").objects.create(
            title="Existing chat", **({"chat_settings": preferences} if preferences else {})
        )
        run = apps.get_model("tasks", "AgentRun").objects.create(
            task=task,
            stage="plan",
            agent="codex",
            sequence=1,
            state="succeeded",
            result={"summary": "Preserved"},
            **({"execution_settings": execution} if execution else {}),
            **({"activity": activity, "usage": usage} if activity else {}),
        )
        executor = MigrationExecutor(connection)
        executor.migrate(latest)
        assert Task.objects.get(pk=task.pk).chat_settings == preferences
        from .models import AgentRun

        migrated = AgentRun.objects.get(pk=run.pk)
        assert migrated.execution_settings == execution
        assert migrated.result["summary"] == "Preserved"
        assert migrated.activity == activity and migrated.usage == usage
        (tasks_head,) = executor.loader.graph.leaf_nodes("tasks")
        assert (
            "tasks",
            "0017_merge_chat_settings_and_usage",
        ) in executor.loader.graph.forwards_plan(tasks_head)
        assert migrated.session_id is None and not migrated.live_text
    finally:
        MigrationExecutor(connection).migrate(latest)


@pytest.mark.parametrize(
    "agent,input_tokens,output_tokens",
    [
        ("codex", 150, 30),
        ("claude", 150, 20),
        ("pi", 90, 10),
    ],
)
def test_configured_runs_preserve_activity_and_usage(
    chat_task, fake_cli, agent, input_tokens, output_tokens
):
    fake_cli(agent, "settings")
    task = save(
        chat_task,
        {
            "agent": agent,
            "model": "test-model",
            "thinking": "high",
            "speed": "fast" if agent == "codex" else "default",
            "sandbox": "read-only",
        },
    )
    task = act(task.id, action="start", revision=task.revision)
    assert Worker().run_once()
    run = task.runs.first()
    assert run.state == "succeeded", run.error
    args = json.loads(run.result["details"])["arguments"]
    assert args[args.index("--model") + 1] == "test-model"
    assert run.execution_settings["thinking"] == "high"
    assert run.execution_settings["effective_sandbox"] == "read-only"
    assert [item["status"] for item in run.activity] == ["complete", "failed"]
    assert run.usage["input_tokens"] == input_tokens
    assert run.usage["output_tokens"] == output_tokens
    assert run.duration_ms is not None
