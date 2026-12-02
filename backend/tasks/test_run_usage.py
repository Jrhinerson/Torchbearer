from datetime import timedelta

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from .models import AgentRun, Task
from .run_usage import RunUsage


def test_codex_counts_cached_input_once_and_uses_one_turn_total():
    usage = RunUsage("codex")
    event = {
        "type": "turn.completed",
        "usage": {"input_tokens": 1000, "cached_input_tokens": 768, "output_tokens": 20},
    }
    usage.feed(event)
    usage.feed(event)
    assert usage.snapshot(complete=True) == {
        "input_tokens": 1000,
        "output_tokens": 20,
        "cache_read_tokens": 768,
        "models": [],
        "partial_metrics": [],
    }


def test_claude_prefers_invocation_totals_and_preserves_a_reported_zero():
    usage = RunUsage("claude")
    usage.feed(
        {
            "type": "assistant",
            "message": {"id": "a", "usage": {"input_tokens": 500, "output_tokens": 42}},
        }
    )
    usage.feed(
        {
            "type": "result",
            "total_cost_usd": 0,
            "modelUsage": {
                "model-a": {
                    "inputTokens": 10,
                    "outputTokens": 4,
                    "cacheReadInputTokens": 90,
                    "cacheCreationInputTokens": 50,
                },
                "model-b": {
                    "inputTokens": 2,
                    "outputTokens": 5,
                    "cacheReadInputTokens": 55,
                    "cacheCreationInputTokens": 0,
                },
            },
        }
    )
    assert usage.snapshot(complete=True) == {
        "input_tokens": 207,
        "output_tokens": 9,
        "cache_read_tokens": 145,
        "cache_write_tokens": 50,
        "estimated_cost_usd": "0",
        "models": ["model-a", "model-b"],
        "partial_metrics": [],
    }


def test_interrupted_claude_usage_deduplicates_assistant_messages():
    usage = RunUsage("claude")
    event = {
        "type": "assistant",
        "message": {
            "id": "a",
            "model": "fixture-model",
            "usage": {"input_tokens": 2, "cache_read_input_tokens": 10, "output_tokens": 0},
        },
    }
    usage.feed(event)
    usage.feed(event)
    report = usage.snapshot(complete=False)
    assert report["input_tokens"] == 12
    assert report["output_tokens"] == 0
    assert report["partial_metrics"] == ["input_tokens", "output_tokens", "cache_read_tokens"]
    assert "estimated_cost_usd" not in report


def test_pi_sums_distinct_assistant_messages_and_keeps_unpriced_calls_unknown():
    usage = RunUsage("pi")
    for cost in (0.01, 0.02, 0):
        usage.feed({"type": "turn_start"})
        event = {
            "type": "message_end",
            "message": {
                "role": "assistant",
                "timestamp": 1,
                "model": "fixture-model",
                "usage": {
                    "input": 5,
                    "output": 2,
                    "cacheRead": 3,
                    "cacheWrite": 0,
                    "cost": {"total": cost},
                },
            },
        }
        usage.feed(event)
        usage.feed(event)
        usage.feed({**event, "type": "turn_end"})
    assert usage.snapshot(complete=True) == {
        "input_tokens": 24,
        "output_tokens": 6,
        "cache_read_tokens": 9,
        "cache_write_tokens": 0,
        "estimated_cost_usd": "0.03",
        "models": ["fixture-model"],
        "partial_metrics": ["estimated_cost_usd"],
    }


def test_missing_and_zeroed_error_usage_remain_unavailable():
    claude = RunUsage("claude")
    claude.feed({"type": "result", "is_error": True, "total_cost_usd": 0})
    assert claude.snapshot(complete=False) is None
    pi = RunUsage("pi")
    pi.feed(
        {
            "type": "message_end",
            "message": {
                "role": "assistant",
                "stopReason": "error",
                "usage": {"input": 0, "output": 0, "cost": {"total": 0}},
            },
        }
    )
    assert pi.snapshot(complete=False) is None


@pytest.mark.django_db
def test_flow_usage_counts_each_started_attempt_and_keeps_legacy_data_partial():
    task = Task.objects.create(title="Usage totals", status="plan")
    now = timezone.now()
    data = (
        ("succeeded", {"input_tokens": 120, "output_tokens": 0, "estimated_cost_usd": "0"}),
        ("failed", {"input_tokens": 10, "output_tokens": 3, "partial_metrics": ["input_tokens"]}),
        ("succeeded", None),
    )
    for index, (state, usage) in enumerate(data, start=1):
        AgentRun.objects.create(
            task=task,
            sequence=index,
            stage="plan",
            agent="claude",
            state=state,
            started_at=now - timedelta(seconds=1),
            finished_at=now,
            usage=usage,
        )
    AgentRun.objects.create(task=task, sequence=4, stage="plan", agent="claude")
    response = APIClient().get(f"/api/v1/tasks/{task.id}/flow/")
    assert response.status_code == 200
    payload = response.json()
    assert payload["runs"][0]["duration_ms"] is None
    assert payload["runs"][1]["duration_ms"] == 1000
    assert payload["runs"][1]["usage"] is None
    assert payload["usage_summary"] == {
        "attempts": 3,
        "duration_ms": 3000,
        "metrics": {
            "input_tokens": {"value": 130, "complete": False},
            "output_tokens": {"value": 3, "complete": False},
            "cache_read_tokens": {"value": None, "complete": False},
            "cache_write_tokens": {"value": None, "complete": False},
            "estimated_cost_usd": {"value": "0", "complete": False},
        },
    }
