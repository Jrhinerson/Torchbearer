"""Task policies determine agents; columns never own assignments."""

from django.db import models


class Agent(models.TextChoices):
    CODEX = "codex", "Codex"
    CLAUDE = "claude", "Claude Code"
    PI = "pi", "Pi"
    ANTIGRAVITY = "antigravity", "Antigravity"
    OPENCODE = "opencode", "OpenCode"


class Stage(models.TextChoices):
    PLAN = "plan", "Plan"
    INTEGRATE = "integrate", "Integrate"
    CODE_REVIEW = "code_review", "Code Review"


class SupportStage(models.TextChoices):
    REFINE = "refine", "Refinement"
    RETRO = "retro", "Retrospective"


class Approach(models.TextChoices):
    FRONTIER = "frontier", "Frontier"
    HYBRID = "hybrid", "Hybrid"
    LOCAL = "local_only", "Local Only"


FRONTIER_AGENTS = [Agent.CODEX, Agent.CLAUDE, Agent.ANTIGRAVITY, Agent.OPENCODE]
NEXT_STAGE = {
    Stage.PLAN: Stage.INTEGRATE,
    Stage.INTEGRATE: Stage.CODE_REVIEW,
    Stage.CODE_REVIEW: "final_approval",
}
REPORT_ONLY_STAGES = {Stage.PLAN, Stage.CODE_REVIEW, *SupportStage.values}


def validate_routing(mode, frontier_agent):
    if mode not in Approach.values:
        raise ValueError("Choose a routing approach before continuing this task.")
    if mode == Approach.LOCAL:
        if frontier_agent is not None:
            raise ValueError("Local Only cannot select a frontier agent.")
    elif frontier_agent not in FRONTIER_AGENTS:
        raise ValueError("Choose a frontier agent for this routing approach.")


def agent_for(task, stage):
    validate_routing(task.routing_mode, task.frontier_agent)
    if stage not in [*Stage.values, *SupportStage.values]:
        raise ValueError("Only working stages and optional support actions run agents.")
    override = task.chat_settings.get(stage, {}).get("agent")
    if override:
        return override
    if task.routing_mode == Approach.LOCAL or (
        task.routing_mode == Approach.HYBRID and stage == Stage.INTEGRATE
    ):
        return Agent.PI
    return task.frontier_agent
