"""The worker owns turns and workflow state. Providers translate a turn into agent I/O."""

import json
import os
from collections.abc import Callable
from dataclasses import dataclass
from functools import cached_property
from pathlib import Path

from .adapters import RunnerFailure
from .models import AgentRun


@dataclass(frozen=True)
class Turn:
    run: AgentRun
    workspace: Path
    schema_path: Path
    timeout: float
    on_log: Callable
    should_stop: Callable
    on_started: Callable
    on_activity: Callable
    on_usage: Callable
    on_text: Callable

    @property
    def workflow(self):
        return self.run.input_context.get("workflow")

    @property
    def prompt(self):
        return json.dumps(self.run.input_context, ensure_ascii=False)

    @cached_property
    def images(self):
        from .conversation_attachments import images_for_turn

        return images_for_turn(self.run)


def execute_legacy(turn, execute):
    run = turn.run
    return execute(
        run.agent,
        run.stage,
        turn.prompt,
        turn.workspace,
        turn.schema_path,
        on_log=turn.on_log,
        on_activity=turn.on_activity,
        should_stop=turn.should_stop,
        on_started=turn.on_started,
        timeout=turn.timeout,
        workflow=turn.workflow,
        execution_settings=run.execution_settings,
        on_usage=turn.on_usage,
        on_text=turn.on_text,
    )


def session_enabled(agent):
    if agent in {"antigravity", "opencode"}:
        return True
    if agent == "claude" and not claude_sdk_configured():
        return False
    if agent not in {"codex", "pi", "claude"}:
        return False
    explicit = os.environ.get(f"TORCHBEARER_{agent.upper()}_TRANSPORT")
    if explicit:
        return explicit == "session"
    return not os.environ.get(f"TORCHBEARER_{agent.upper()}_COMMAND")


def steering_enabled(agent):
    return session_enabled(agent) and agent in {"codex", "pi"}


def images_enabled(agent):
    return session_enabled(agent) and agent in {"codex", "pi", "antigravity"}


def claude_sdk_configured():
    return bool(os.environ.get("ANTHROPIC_API_KEY")) or any(
        os.environ.get(name) == "1"
        for name in (
            "CLAUDE_CODE_USE_BEDROCK",
            "CLAUDE_CODE_USE_VERTEX",
            "CLAUDE_CODE_USE_FOUNDRY",
        )
    )


def execute_turn(turn, pool, legacy):
    agent = turn.run.agent
    selected = turn.run.execution_settings.get("transport")
    available = session_enabled(agent)
    if selected == "session" and not available:
        raise RunnerFailure(
            "The queued session transport is unavailable. Check its configuration before retrying.",
            "blocked",
        )
    session = selected != "legacy" and available
    has_images = turn.run.attachments.exclude(mime="").exists()
    if has_images and not (session and images_enabled(agent)):
        raise RunnerFailure("This agent transport cannot receive image attachments.", "blocked")
    if agent == "codex" and session:
        from .codex_session import execute_codex

        return execute_codex(turn, pool)
    if agent == "antigravity":
        from .acp_session import execute_acp

        return execute_acp(turn, pool)
    if agent == "opencode":
        from .opencode_session import execute_opencode

        return execute_opencode(turn, pool)
    if agent == "pi" and session:
        from .pi_session import execute_pi

        return execute_pi(turn, pool)
    if agent == "claude" and session:
        from .claude_session import execute_claude

        return execute_claude(turn, pool)
    result, _ = execute_legacy(turn, legacy)
    return result
