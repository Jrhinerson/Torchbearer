"""Validated preferences and durable, per-attempt execution settings."""

from rest_framework.exceptions import ValidationError

from .capabilities import capabilities
from .cli import resolve_command
from .execution import policy_for
from .provider_turns import session_enabled
from .routing import Agent


def validate_chat_settings(value, default_agent, stage, workflow):
    if not isinstance(value, dict) or set(value) - {
        "agent",
        "model",
        "thinking",
        "speed",
        "sandbox",
    }:
        raise ValidationError({"chat_settings": "Choose supported chat settings."})
    if not value:
        return {}
    agent = value.get("agent", default_agent)
    if agent not in Agent.values:
        raise ValidationError({"agent": "Choose an installed agent."})
    try:
        command = resolve_command(agent)
    except ValueError as error:
        raise ValidationError({"agent": str(error)}) from error
    if not command and not (agent == Agent.CLAUDE and session_enabled(agent)):
        raise ValidationError({"agent": "Install this agent before selecting it."})
    catalog = capabilities(agent, command)
    model_id = value.get("model", "")
    model = next((entry for entry in catalog["models"] if entry["id"] == model_id), None)
    if model is None:
        raise ValidationError({"model": "This model is unavailable. Refresh the model list."})
    thinking = value.get("thinking", "default")
    speed = value.get("speed", "default")
    sandbox = value.get("sandbox", "default")
    if thinking not in ["default", *model["thinking_levels"]]:
        raise ValidationError({"thinking": "This model does not support that thinking level."})
    if speed not in model["speeds"]:
        raise ValidationError({"speed": "This model does not support that speed."})
    if sandbox not in catalog["sandboxes"] or (
        sandbox == "workspace-write" and not policy_for(stage, workflow).can_write
    ):
        raise ValidationError({"sandbox": "This stage permits read-only access."})
    return {
        "agent": agent,
        "model": model_id,
        "thinking": thinking,
        "speed": speed,
        "sandbox": sandbox,
    }


def settings_snapshot(task, stage, agent):
    from workflows.profiles import workflow_snapshot

    workflow = workflow_snapshot(task)
    value = validate_chat_settings(task.chat_settings.get(stage, {}), agent, stage, workflow)
    policy = policy_for(stage, workflow)
    sandbox = value.get("sandbox", "default")
    return {
        **value,
        "agent": agent,
        "transport": "session" if session_enabled(agent) else "legacy",
        "effective_sandbox": ("workspace-write" if policy.can_write else "read-only")
        if sandbox == "default"
        else sandbox,
    }
