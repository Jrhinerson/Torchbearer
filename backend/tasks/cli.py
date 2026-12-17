"""Resolve trusted local executables without passing prompts through a command shell."""

import json
import os
import shutil
from pathlib import Path

from .routing import Agent

PACKAGES = {
    "codex": ["@openai/codex/bin/codex.js"],
    "claude": ["@anthropic-ai/claude-code/cli.js"],
    "pi": [
        "@earendil-works/pi-coding-agent/dist/cli.js",
        "@mariozechner/pi-coding-agent/dist/cli.js",
    ],
}
LABELS = dict(Agent.choices)


def resolve_command(agent):
    override = os.environ.get(f"TORCHBEARER_{agent.upper()}_COMMAND")
    if override:
        try:
            command = json.loads(override)
        except ValueError as error:
            raise ValueError("CLI command overrides must be JSON arrays.") from error
        if (
            not isinstance(command, list)
            or not command
            or not all(isinstance(part, str) and part for part in command)
        ):
            raise ValueError("CLI command overrides must be nonempty JSON arrays of strings.")
        if Path(command[0]).suffix.lower() in {".cmd", ".bat", ".ps1"}:
            raise ValueError("Use the underlying executable, not a shell script, in CLI overrides.")
        return command
    executable = shutil.which("agy" if agent == Agent.ANTIGRAVITY else agent)
    if not executable:
        return None
    path = Path(executable)
    if path.suffix.lower() in {".cmd", ".bat", ".ps1"}:
        if agent == Agent.OPENCODE:
            for package in ("opencode-ai", "@opencode/cli"):
                binary = path.parent / "node_modules" / package / "bin" / "opencode.exe"
                if binary.is_file():
                    return [str(binary)]
        node = shutil.which("node")
        for package in PACKAGES.get(agent, []):
            entry = path.parent / "node_modules" / package
            if node and entry.is_file():
                return [node, str(entry)]
        return None
    return [str(path)]


def agent_catalog(*, discover=True):
    from .capabilities import capabilities
    from .provider_turns import images_enabled, session_enabled, steering_enabled

    catalog = []
    for agent, label in LABELS.items():
        try:
            command = resolve_command(agent)
            available = command is not None or (agent == Agent.CLAUDE and session_enabled(agent))
        except ValueError:
            command = None
            available = False
        catalog.append(
            {
                "id": agent,
                "label": label,
                "kind": "local" if agent == Agent.PI else "frontier",
                "available": available,
                "interactive": session_enabled(agent),
                "steering": steering_enabled(agent),
                "images": images_enabled(agent),
                **(capabilities(agent, command) if discover else {}),
            }
        )
    return catalog
