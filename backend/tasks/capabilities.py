"""Local model metadata only; never read credentials or make provider API requests."""

import json
import os
import re
import subprocess
import threading
import time
from functools import lru_cache
from pathlib import Path

EFFORTS = ["off", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]
CLI_PROBE_LOCK = threading.Lock()
CATALOG_SIZE = 4 * 1024 * 1024


def model_entry(model_id, label, efforts=(), fast=False):
    return {
        "id": model_id,
        "label": label,
        "thinking_levels": [level for level in EFFORTS if level in efforts],
        "speeds": ["default", "standard", "fast"] if fast else ["default"],
    }


@lru_cache(maxsize=24)
def _cli_output(command, args, bucket):
    try:
        result = subprocess.run(
            [*command, *args],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            timeout=4,
            encoding="utf-8",
            errors="replace",
            check=False,
            **({"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}),
        )
        return result.stdout if result.returncode == 0 else ""
    except OSError, subprocess.TimeoutExpired:
        return ""


def cli_output(command, args, bucket):
    with CLI_PROBE_LOCK:
        return _cli_output(command, args, bucket)


@lru_cache(maxsize=8)
def _codex_entries(path, identity):
    with path.open("rb") as source:
        content = source.read(CATALOG_SIZE + 1)
    if len(content) > CATALOG_SIZE:
        raise ValueError("Oversized catalog")
    return json.loads(content)["models"]


def capabilities(agent, command=None):
    models = [model_entry("", "Provider default")]
    note = "Model discovery unavailable; provider defaults remain available."
    if agent == "codex":
        try:
            home = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
            path = home / "models_cache.json"
            info = path.stat()
            if info.st_size > CATALOG_SIZE:
                raise ValueError("Oversized catalog")
            entries = _codex_entries(
                path, (info.st_size, info.st_mtime_ns, info.st_ctime_ns, info.st_ino)
            )
            for entry in entries:
                if entry.get("visibility") != "list" or not isinstance(entry.get("slug"), str):
                    continue
                models.append(
                    model_entry(
                        entry["slug"],
                        entry.get("display_name") or entry["slug"],
                        [level["effort"] for level in entry.get("supported_reasoning_levels", [])],
                        any(
                            tier.get("id") == "priority" for tier in entry.get("service_tiers", [])
                        ),
                    )
                )
            if len(models) > 1:
                note = "Models from the local Codex catalog; account access is checked at launch."
        except OSError, ValueError, KeyError, TypeError, AttributeError:
            models = models[:1]
    elif command and not os.environ.get(f"TORCHBEARER_{agent.upper()}_COMMAND"):
        bucket = int(time.monotonic() // 60)
        if agent == "claude":
            help_text = cli_output(tuple(command), ("--help",), bucket)
            if "--model" in help_text:
                # Stable CLI aliases, not versioned model identifiers.
                for alias in ("opus", "sonnet", "haiku"):
                    levels = ["low", "medium", "high"] if alias != "haiku" else []
                    if "--effort" not in help_text:
                        levels = []
                    models.append(model_entry(alias, alias.title(), levels))
                note = "Claude CLI aliases; availability depends on your account."
        elif agent == "pi":
            output = cli_output(tuple(command), ("--offline", "--list-models"), bucket)
            for line in output.splitlines():
                parts = line.split()
                if len(parts) == 6 and parts[4] in {"yes", "no"}:
                    model_id = f"{parts[0]}/{parts[1]}"
                    if re.fullmatch(r"[\w./:@+-]+", model_id):
                        models.append(
                            model_entry(
                                model_id,
                                model_id,
                                ["off", "minimal", "low", "medium", "high"]
                                if parts[4] == "yes"
                                else [],
                            )
                        )
            if len(models) > 1:
                note = "Models configured in the local Pi registry."
    return {
        "models": models,
        "capability_note": note,
        "sandboxes": ["default", "read-only", "workspace-write"],
    }
