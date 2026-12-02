import json
import time

import pytest

from .adapters import RunnerFailure, arguments, execute, validate_result


def run_fixture(tmp_path, agent, **kwargs):
    return execute(
        agent,
        "plan",
        json.dumps(
            {"stage": "plan", "title": "Literal `text` $(command) \u2028"}, ensure_ascii=False
        ),
        tmp_path,
        tmp_path / "result.schema.json",
        kwargs.get("on_log", lambda log: None),
        kwargs.get("should_stop", lambda: None),
        timeout=kwargs.get("timeout", 10),
    )


@pytest.mark.parametrize("agent", ["codex", "claude", "pi"])
def test_all_cli_protocols_preserve_prompt_and_unicode(agent, fake_cli, tmp_path):
    fake_cli(agent, "echo")
    result, version = run_fixture(tmp_path, agent)
    assert result["outcome"] == "complete"
    assert "$(command)" in result["details"]
    assert "\u2028" in result["details"]
    assert version


@pytest.mark.parametrize("scenario", ["error", "malformed"])
def test_failed_or_malformed_cli_is_not_a_success(scenario, fake_cli, tmp_path):
    fake_cli("codex", scenario)
    with pytest.raises(RunnerFailure):
        run_fixture(tmp_path, "codex")


@pytest.mark.parametrize("scenario", ["denied", "denied_event"])
def test_denied_tools_are_blocked(fake_cli, tmp_path, scenario):
    fake_cli("claude", scenario)
    with pytest.raises(RunnerFailure) as error:
        run_fixture(tmp_path, "claude")
    assert error.value.state == "blocked"


def test_cancellation_kills_descendants(fake_cli, tmp_path):
    fake_cli("pi", "hang")
    heartbeat = tmp_path / "heartbeat.txt"
    with pytest.raises(RunnerFailure) as error:
        run_fixture(tmp_path, "pi", should_stop=lambda: "cancelled" if heartbeat.exists() else None)
    assert error.value.state == "cancelled"
    content = heartbeat.read_text()
    time.sleep(0.2)
    assert heartbeat.read_text() == content


def test_timeout_stops_agent(fake_cli, tmp_path):
    fake_cli("codex", "hang")
    with pytest.raises(RunnerFailure, match="timeout"):
        run_fixture(tmp_path, "codex", timeout=0.3)


def test_verbose_stderr_is_drained_and_logs_are_bounded(fake_cli, tmp_path):
    fake_cli("codex", "verbose")
    logs = []
    result, _ = run_fixture(tmp_path, "codex", on_log=logs.append)
    assert result["outcome"] == "complete"
    assert logs and max(map(len, logs)) <= 128000


def test_implementation_requires_reported_passing_commands():
    with pytest.raises(RunnerFailure, match="passing validation"):
        validate_result(
            {"outcome": "complete", "summary": "Done", "details": "No tests", "tests": []},
            "integrate",
        )
    assert "workspace-write" in arguments("codex", "integrate", "schema")
    assert "read-only" in arguments("codex", "plan", "schema")
    assert "read-only" in arguments("codex", "code_review", "schema")
    assert "edit" not in arguments("pi", "code_review", "schema")[-1]
    assert "Edit" not in arguments("claude", "code_review", "schema")


@pytest.mark.parametrize("agent", ["codex", "claude", "pi"])
def test_overlapping_activity_events_pair_and_sanitize(agent, fake_cli, tmp_path):
    fake_cli(agent, "activity_overlap")
    updates = []
    result, _ = execute(
        agent,
        "plan",
        json.dumps({"stage": "plan", "title": "Activity overlap"}, ensure_ascii=False),
        tmp_path,
        tmp_path / "result.schema.json",
        lambda log: None,
        lambda: None,
        timeout=10,
        on_activity=lambda activity: updates.append(activity),
    )
    assert result["outcome"] == "complete"
    assert updates
    final = updates[-1]
    assert [item["id"] for item in final] == ["call-1", "call-2"]
    assert final[0]["label"] == "Bash"
    assert final[0]["status"] == "complete"
    assert final[0]["target"] == "pytest backend"
    assert final[0]["duration_ms"] is not None
    assert final[1]["status"] == "failed"
    assert len(final[1]["target"]) <= 240
    assert "\n" not in final[1]["target"]
    assert "\t" not in final[0]["target"]


@pytest.mark.parametrize("agent", ["codex", "claude", "pi"])
def test_silent_command_flushes_running_activity_before_exit_and_on_cancel(
    agent, fake_cli, tmp_path
):
    fake_cli(agent, "activity_silent")
    updates = []
    started_marker = tmp_path / "activity-started.txt"

    def should_stop():
        if started_marker.exists() and updates and updates[-1][0]["status"] == "running":
            return "cancelled"
        return None

    with pytest.raises(RunnerFailure) as error:
        execute(
            agent,
            "plan",
            json.dumps({"stage": "plan", "title": "Silent"}, ensure_ascii=False),
            tmp_path,
            tmp_path / "result.schema.json",
            lambda log: None,
            should_stop,
            timeout=10,
            on_activity=lambda activity: updates.append(activity),
        )
    assert error.value.state == "cancelled"
    assert updates
    assert updates[-1][0]["id"] == "cmd-silent"
    assert updates[-1][0]["status"] == "running"
    assert updates[-1][0]["target"] == "python -m pytest -q"
