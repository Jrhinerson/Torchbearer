"""Normalize usage at the scope each CLI reports and aggregate finished attempts."""

from decimal import Decimal

TOKEN_METRICS = ("input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens")
COST = "estimated_cost_usd"
METRICS = (*TOKEN_METRICS, COST)
CODEX_FIELDS = ("input_tokens", "output_tokens", "cached_input_tokens", "cache_write_input_tokens")
CLAUDE_FIELDS = (
    "input_tokens",
    "output_tokens",
    "cache_read_input_tokens",
    "cache_creation_input_tokens",
)
CLAUDE_MODEL_FIELDS = (
    "inputTokens",
    "outputTokens",
    "cacheReadInputTokens",
    "cacheCreationInputTokens",
)
PI_FIELDS = ("input", "output", "cacheRead", "cacheWrite")


def _object(value):
    return value if isinstance(value, dict) else {}


def _tokens(raw, fields, *, cache_included=False):
    raw = _object(raw)
    result = {
        metric: value
        for metric, field in zip(TOKEN_METRICS, fields, strict=True)
        if type(value := raw.get(field)) is int and value >= 0
    }
    if not cache_included and "input_tokens" in result:
        result["input_tokens"] += result.get("cache_read_tokens", 0) + result.get(
            "cache_write_tokens", 0
        )
    return result


def _cost(raw):
    if type(raw) in (int, float):
        amount = Decimal(str(raw))
        if amount.is_finite() and amount >= 0:
            return str(amount)
    return None


def _models(*values):
    return [
        " ".join(value.split())[:160]
        for value in values
        if isinstance(value, str) and value.strip()
    ]


def _total(metric, values):
    if not values:
        return None
    if metric == COST:
        return str(sum(Decimal(value) for value in values))
    return sum(values)


def _combine(reports, *, complete=True):
    totals = {}
    partial = []
    for metric in METRICS:
        values = [report[metric] for report in reports if metric in report]
        if values:
            totals[metric] = _total(metric, values)
            if not complete or len(values) < len(reports):
                partial.append(metric)
    models = sorted({model for report in reports for model in report.get("models", [])})
    if not totals and not models:
        return None
    return {**totals, "models": models, "partial_metrics": partial}


class RunUsage:
    def __init__(self, agent):
        self.agent = agent
        self.observed = {}
        self.final = None
        self.pi_turn = 0

    def feed(self, event):
        kind = event.get("type")
        if self.agent == "codex" and kind == "turn.completed":
            tokens = _tokens(event.get("usage"), CODEX_FIELDS, cache_included=True)
            if tokens:
                self.final = _combine([{**tokens, "models": _models(event.get("model"))}])
        elif self.agent == "claude" and kind == "result":
            self._claude_result(event)
        elif self.agent == "claude" and kind == "assistant":
            message = _object(event.get("message"))
            if isinstance(message.get("id"), str):
                self.observed[message["id"]] = {
                    **_tokens(message.get("usage"), CLAUDE_FIELDS),
                    "models": _models(message.get("model")),
                }
        elif self.agent == "pi" and kind == "turn_start":
            self.pi_turn += 1
        elif self.agent == "pi" and kind == "message_end":
            self._pi_message(_object(event.get("message")))

    def _claude_result(self, event):
        model_usage = _object(event.get("modelUsage"))
        reports = [
            {
                **_tokens(model, CLAUDE_MODEL_FIELDS),
                "models": _models(model.get("canonicalModel") or name),
            }
            for name, model in model_usage.items()
            if isinstance(model, dict)
        ]
        if any(any(metric in report for metric in TOKEN_METRICS) for report in reports):
            report = _combine(reports)
        else:
            tokens = _tokens(event.get("usage"), CLAUDE_FIELDS)
            models = [model for report in reports for model in report["models"]]
            report = _combine([{**tokens, "models": models}]) if tokens else None
        report = report or _combine(list(self.observed.values()), complete=False)
        amount = _cost(event.get("total_cost_usd"))
        unknown_basis = any(
            _object(model).get("costBasis") == "unknown" for model in model_usage.values()
        )
        if amount is not None and (
            Decimal(amount) > 0 or not (unknown_basis or event.get("is_error"))
        ):
            report = report or {"models": [], "partial_metrics": []}
            report[COST] = amount
            if unknown_basis:
                report["partial_metrics"].append(COST)
        if report:
            self.final = report

    def _pi_message(self, message):
        if message.get("role") != "assistant":
            return
        usage = _object(message.get("usage"))
        tokens = _tokens(usage, PI_FIELDS)
        amount = _cost(_object(usage.get("cost")).get("total"))
        if (
            message.get("stopReason") in ("error", "aborted")
            and tokens
            and not any(tokens.values())
        ):
            tokens = {}
        models = _models(message.get("model"))
        report = {**tokens, "models": models}
        # Pi also emits zero when the model has no configured token rates.
        if amount is not None and Decimal(amount) > 0:
            report[COST] = amount
        message_id = message.get("id")
        timestamp = message.get("timestamp")
        if isinstance(message_id, str) and message_id:
            key = message_id
        elif self.pi_turn or type(timestamp) is int:
            key = (self.pi_turn, timestamp if type(timestamp) is int else None)
        else:
            key = len(self.observed)
        self.observed[key] = report

    def snapshot(self, *, complete):
        if self.final is not None:
            return self.final
        return _combine(list(self.observed.values()), complete=complete and self.agent == "pi")


def summarize_usage(runs):
    attempts = [run for run in runs if run.started_at and run.finished_at]
    metrics = {}
    for metric in METRICS:
        values = [run.usage[metric] for run in attempts if run.usage and metric in run.usage]
        partial = any(metric in (run.usage or {}).get("partial_metrics", []) for run in attempts)
        metrics[metric] = {
            "value": _total(metric, values),
            "complete": bool(values) and len(values) == len(attempts) and not partial,
        }
    return {
        "attempts": len(attempts),
        "duration_ms": sum(run.duration_ms for run in attempts) if attempts else None,
        "metrics": metrics,
    }
