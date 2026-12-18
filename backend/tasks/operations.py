"""Read-only views of task ownership, attention, and recorded execution."""

import hashlib
import json
from collections import Counter
from datetime import datetime
from functools import lru_cache
from uuid import UUID

from django.conf import settings
from django.core import signing
from django.db import connections
from django.db.models import Case, Count, F, OuterRef, Prefetch, Q, Subquery, When
from django.db.models.functions import Coalesce
from django.utils import timezone
from projects.readiness import MESSAGES, project_readiness
from projects.serializers import ProjectSerializer
from rest_framework.exceptions import ValidationError
from workflows.profiles import workflow_snapshot

from .cli import agent_catalog
from .models import AgentRun, BoardPosition, ConversationRequest, Task
from .operations_events import changed_tasks
from .operations_events import version as operations_version
from .routing import NEXT_STAGE, Stage, agent_for
from .run_usage import summarize_usage
from .serializers import DecisionSerializer, RunSerializer, TaskSerializer
from .worker import worker_status

STAGE_LABELS = {
    "plan": "Plan",
    "integrate": "Integrate",
    "code_review": "Code review",
    "final_approval": "Final approval",
    "refine": "Refinement",
    "retro": "Retrospective",
}
GROUPS = ("backlog", "active", "needs_you", "done")
PAGE_SIZE = 24
BOARD_CURSOR = "torchbearer.operations.cards.v1"
HISTORY_PAGE_SIZE = 24
CARD_FIELDS = (
    "id",
    "title",
    "github_repository",
    "github_issue_number",
    "github_issue_version",
    "github_issue_reviewed",
    "github_pull__repository",
    "github_pull__number",
    "github_pull__failed",
    "github_pull__version",
    "github_pull__reviewed",
    "github_pull__completed_from_merge",
    "workflow_snapshot",
    "project__id",
    "project__name",
    "project__path",
    "project__removed",
    "routing_mode",
    "frontier_agent",
    "chat_settings",
    "status",
    "revision",
    "completed_at",
    "created_at",
    "updated_at",
    "project__icon",
    "project__color",
)


def pending_requests():
    return ConversationRequest.objects.filter(
        run_id=OuterRef("pk"), expired=False, answer__isnull=True
    )


def preceding_queued_runs():
    return (
        AgentRun.objects.filter(state="queued")
        .filter(
            Q(created_at__lt=OuterRef("created_at"))
            | Q(created_at=OuterRef("created_at"), pk__lt=OuterRef("pk"))
        )
        .order_by()
        .values("state")
        .annotate(total=Count("pk"))
        .values("total")
    )


def task_queryset(queryset=None):
    if queryset is None:
        queryset = Task.objects.all()
    return queryset.select_related("project", "github_pull").prefetch_related(
        Prefetch(
            "runs",
            queryset=AgentRun.objects.annotate(
                pending_request=Subquery(pending_requests().values("id")[:1]),
                pending_since=Subquery(pending_requests().values("created_at")[:1]),
                queue_position=Case(
                    When(state="queued", then=Coalesce(Subquery(preceding_queued_runs()), 0) + 1)
                ),
            )
            .only(
                "task_id",
                "stage",
                "agent",
                "state",
                "sequence",
                "error",
                "cancel_requested",
                "worker_id",
                "created_at",
                "started_at",
                "finished_at",
                "activity",
            )
            .order_by("-sequence")[:1],
            to_attr="operation_runs",
        )
    )


def filtered(queryset, params):
    project = params.get("project", "").strip()
    query = params.get("q", "").strip()[:200]
    if project == "none":
        queryset = queryset.filter(project__isnull=True)
    elif project:
        try:
            UUID(project)
        except ValueError as error:
            raise ValidationError({"project": "Choose a valid project."}) from error
        queryset = queryset.filter(project_id=project)
    if query:
        match = Q(title__icontains=query) | Q(description__icontains=query)
        match |= Q(project__name__icontains=query) | Q(github_repository__icontains=query)
        number = query.removeprefix("#")
        if number.isascii() and number.isdecimal() and len(number) <= 16:
            match |= Q(github_issue_number=int(number))
        queryset = queryset.filter(match)
    return queryset, {"project": project, "q": query}


def with_github_updates(queryset):
    return queryset.filter(
        (~Q(github_issue_version="") & ~Q(github_issue_version=F("github_issue_reviewed")))
        | (
            Q(github_pull__isnull=False)
            & ~Q(github_pull__version="")
            & ~Q(github_pull__version=F("github_pull__reviewed"))
        )
    )


def latest_run(task):
    if hasattr(task, "operation_runs"):
        return next(iter(task.operation_runs), None)
    return task.runs.first()


def owner_for(task, stage):
    try:
        return agent_for(task, stage)
    except ValueError:
        return None


def is_worker_run(run, worker):
    return bool(
        run
        and run.state == "running"
        and worker["available"]
        and (
            (run.worker_id and run.worker_id == worker.get("worker_id"))
            or run.id == worker.get("active_run")
        )
    )


def operation_group(task, run):
    if task.completed_at:
        pull = getattr(task, "github_pull", None)
        if pull and pull.failed and pull.version != pull.reviewed:
            return "needs_you"
        return "done"
    if (
        run
        and run.state == "running"
        and not run.cancel_requested
        and getattr(run, "pending_request", None)
    ):
        return "needs_you"
    if run and run.state in {"queued", "running"}:
        return "active"
    if task.routing_mode and task.status == "backlog" and not run:
        return "backlog"
    return "needs_you"


def projection(task, worker):
    snapshot = workflow_snapshot(task)
    run = latest_run(task)
    applicable = run and (
        run.stage == task.status
        or (task.status == "backlog" and run.stage == "refine")
        or task.status == "final_approval"
    )
    agent = (
        run.agent
        if applicable
        else owner_for(task, task.status if task.status in Stage.values else "plan")
    )
    state = run.state if run else "ready"
    pending = getattr(run, "pending_request", None)
    group = operation_group(task, run)
    if group == "done":
        pull = getattr(task, "github_pull", None)
        reason = "Merged on GitHub" if pull and pull.completed_from_merge else "Approved"
    elif task.completed_at:
        reason = "GitHub check failed"
    elif group == "needs_you" and pending and state == "running":
        reason = "Answer question"
    elif group == "active":
        reason = "Stopping" if run.cancel_requested else state.title()
        if not worker["available"]:
            reason += " · worker offline"
    elif task.routing_mode is None:
        reason = "Choose routing"
    elif task.status == "final_approval":
        reason = "Give final approval"
    elif run:
        if state == "succeeded":
            reason = {
                "plan": "Approve plan",
                "integrate": "Approve validation",
                "code_review": "Approve review",
                "refine": "Review refinement",
            }.get(run.stage, "Review result")
        else:
            reason = {
                "blocked": "Answer or resolve blocker",
                "failed": "Review failure",
                "cancelled": "Retry or revise",
                "interrupted": "Review interrupted work",
            }.get(state, "Review task")
    elif task.status == "backlog":
        reason = "Ready"
    else:
        reason = "Review missing execution history"
    next_stage = NEXT_STAGE.get(task.status)
    if (
        snapshot.get("execution_mode") == "decision"
        and group == "needs_you"
        and (task.status == "final_approval" or (run and run.state == "succeeded"))
    ):
        reason = {
            "plan": "Approve investigation plan",
            "integrate": "Approve findings",
            "code_review": "Approve decision review",
            "final_approval": "Accept decision",
        }.get(task.status, reason)
    next_agent = owner_for(task, next_stage) if next_stage in Stage.values else None
    return {
        "group": group,
        "reason": reason,
        "state": "approved" if task.completed_at else state,
        "request_id": str(pending) if pending else None,
        "queue_position": getattr(run, "queue_position", None),
        "since": (
            task.completed_at
            or getattr(run, "pending_since", None)
            or (run.finished_at or run.started_at or run.created_at if run else task.updated_at)
        ),
        "live_status": next(
            (
                item.get("label", "")
                for item in reversed(run.activity)
                if item.get("status") == "running"
            ),
            "",
        )
        if run and state == "running"
        else "",
        "agent": agent,
        "next_agent": next_agent,
        "stage_label": snapshot.get("stage_labels", {}).get(
            task.status, STAGE_LABELS.get(task.status, "Backlog")
        ),
        "workflow_name": snapshot["name"],
        "running": is_worker_run(run, worker),
    }


def execution_status(task, run):
    if task.project_id and task.status == "backlog" and not run:
        if not hasattr(task, "_execution_status"):
            task._execution_status = project_readiness(task.project)
        state = task._execution_status
        return state == "ready", MESSAGES.get(state, "")
    return bool(task.repository_id), "" if task.repository_id else "Choose a Git project"


def action_descriptors(task, run):
    active = bool(run and run.state in {"queued", "running"})
    actions = []

    def add(action, label, enabled=True, reason="", fingerprint=False):
        actions.append(
            {
                "action": action,
                "label": label,
                "enabled": enabled,
                "reason": reason,
                "requires_fingerprint": fingerprint,
            }
        )

    if active:
        add(
            "cancel",
            "Stop reply",
            not run.cancel_requested,
            "Stop already requested" if run.cancel_requested else "",
        )
    elif not task.completed_at:
        if task.routing_mode is None:
            add("settings", "Choose routing")
        elif task.status == "backlog":
            ready, reason = execution_status(task, run)
            add(
                "start",
                "Start planning",
                ready,
                reason,
                bool(run),
            )
            add(
                "refine",
                "Answer question"
                if run and run.state == "blocked"
                else "Continue refinement"
                if run and run.state == "succeeded"
                else "Retry refinement"
                if run
                else "Refine task",
                ready,
                reason,
            )
        elif run:
            if run.state == "succeeded":
                action = "final_approve" if task.status == "final_approval" else "approve"
                add(action, projection(task, {"available": False})["reason"], fingerprint=True)
            elif task.status in Stage.values:
                add("retry", "Retry reply")
            if task.status == "plan":
                add("plan_message", "Answer question" if run.state == "blocked" else "Send message")
            elif task.status in {"integrate", "code_review"}:
                add("revise", "Request revision")
            if task.status in {"integrate", "code_review", "final_approval"}:
                add("send_back", "Send back")
    elif run:
        add(
            "retro",
            "Retry retrospective"
            if run.stage == "retro" and run.state != "succeeded"
            else "Run retrospective",
        )
    return actions


def card(task, worker):
    run = latest_run(task)
    project = task.project
    pull = getattr(task, "github_pull", None)
    snapshot = workflow_snapshot(task)
    return {
        "id": task.id,
        "title": task.title,
        "github_repository": task.github_repository,
        "github_issue_number": task.github_issue_number,
        "github_issue_version": task.github_issue_version,
        "github_issue_reviewed": task.github_issue_reviewed,
        "github_pull": {
            "repository": pull.repository,
            "number": pull.number,
            "failed": pull.failed,
            "version": pull.version,
            "reviewed": pull.reviewed,
        }
        if pull
        else None,
        "workflow_snapshot": {
            "name": snapshot["name"],
            "steps": snapshot.get("steps", []),
            "execution_mode": snapshot.get("execution_mode", "legacy"),
            "stage_labels": snapshot.get("stage_labels", {}),
        },
        "project": {
            "id": project.id,
            "name": project.name,
            "path": project.path,
            "removed": project.removed,
            "icon": project.icon,
            "color": project.color,
            "emblem": ProjectSerializer().get_emblem(project),
        }
        if project
        else None,
        "routing_mode": task.routing_mode,
        "stage_agents": {stage: owner_for(task, stage) for stage in Stage}
        if task.routing_mode
        else {},
        "status": task.status,
        "revision": task.revision,
        "completed_at": task.completed_at,
        "latest_run": {"id": run.id, "stage": run.stage, "agent": run.agent, "state": run.state}
        if run
        else None,
        "created_at": task.created_at,
        "updated_at": task.updated_at,
        "operations": projection(task, worker),
    }


def board_positions(tasks, filters):
    positions = BoardPosition.objects.all()
    if filters["project"] == "none":
        positions = positions.filter(project_id__isnull=True)
    elif filters["project"]:
        positions = positions.filter(project_id=filters["project"])
    if filters["q"]:
        positions = positions.filter(task_id__in=tasks.order_by().values("pk"))
    return positions


def board_summary(positions, tasks, worker, filters, *, include_github=False):
    counts = dict.fromkeys(GROUPS, 0)
    activity = {}
    github_update_count = 0
    totals = positions.values("project_id", "group").annotate(total=Count("pk"))
    if include_github:
        updating = with_github_updates(tasks).order_by().values("pk")
        totals = totals.annotate(github_updates=Count("pk", filter=Q(task_id__in=updating)))
    for row in totals:
        group, total, project = row["group"], row["total"], row["project_id"]
        counts[group] += total
        github_update_count += row.get("github_updates", 0)
        if project:
            activity.setdefault(str(project), {})[group] = total
    active_tasks = tasks.order_by().values("pk")
    # The latest-attempt index keeps this bounded even with deep attempt history.
    latest = AgentRun.objects.filter(task_id=OuterRef("task_id")).order_by("-sequence")
    runs = (
        AgentRun.objects.filter(
            task_id__in=active_tasks,
            state__in=["queued", "running"],
            id=Subquery(latest.values("id")[:1]),
        )
        .select_related("task")
        .only("id", "agent", "state", "worker_id", "task__title")
        .order_by("created_at", "id")
    )
    queued = Counter()
    running = Counter()
    next_queued = None
    for run in runs:
        if run.state == "queued":
            queued[run.agent] += 1
            if next_queued is None:
                next_queued = run.task.title
        if is_worker_run(run, worker):
            running[run.agent] += 1
    agents = agent_catalog(discover=False)
    for agent in agents:
        agent.update(queued=queued[agent["id"]], running=running[agent["id"]])
    return {
        **({"read_only": True} if settings.DEMO_MODE else {}),
        "counts": counts,
        **({"github_update_count": github_update_count} if include_github else {}),
        "next_queued": next_queued,
        "project_activity": activity,
        "agents": agents,
        "worker": worker,
        "observed_at": timezone.now(),
        "filters": filters,
    }


def board_page(params, view):
    change_cursor = operations_version()
    filtered_tasks, filters = filtered(Task.objects.filter(archived_at__isnull=True), params)
    positions = board_positions(filtered_tasks, filters)
    worker = worker_status()
    if view == "summary":
        return {
            **board_summary(positions, filtered_tasks, worker, filters),
            "change_cursor": change_cursor,
        }

    group = params.get("group", "")
    cursor = params.get("cursor", "")
    try:
        if (group and group not in GROUPS) or (cursor and not group):
            raise ValueError
        limits = {key: int(params.get(f"limit_{key}", PAGE_SIZE)) for key in GROUPS}
        if any(not 1 <= limit <= 2**31 - 1 for limit in limits.values()):
            raise ValueError
        before = None
        if cursor:
            saved = signing.loads(cursor, salt=BOARD_CURSOR)
            if saved["filters"] != filters or saved["group"] != group:
                raise ValueError
            created = datetime.fromisoformat(saved["created"])
            before = Q(created_at__lt=created) | Q(
                created_at=created, task_id__lt=UUID(saved["id"])
            )
        anchor = UUID(params["anchor"]) if params.get("anchor") and not group else None
        known = set()
        since = None
        if "since" in params and not group:
            since = int(params["since"])
            known_ids = params.get("known", "").split(",") if params.get("known") else []
            if not 0 <= since < 2**63 or len(known_ids) > 128:
                raise ValueError
            known = {UUID(identifier) for identifier in known_ids}
    except (ValueError, KeyError, TypeError, signing.BadSignature) as error:
        raise ValidationError({"page": "Invalid Operations page."}) from error

    cursors = {}
    selected = {}
    live_ids = set()
    for key in (group,) if group else GROUPS:
        page = positions.filter(group=key).order_by("-created_at", "-task_id")
        if before is not None:
            page = page.filter(before)
        limit = PAGE_SIZE if group else limits[key]
        rows = list(page.values_list("task_id", "created_at")[: limit + 1])
        if len(rows) > limit:
            identifier, created = rows[limit - 1]
            cursors[key] = signing.dumps(
                {
                    "filters": filters,
                    "group": key,
                    "created": created.isoformat(),
                    "id": str(identifier),
                },
                salt=BOARD_CURSOR,
            )
        selected.update(rows[:limit])
        if key == "active":
            live_ids.update(task_id for task_id, _ in rows[:limit])
    if anchor and anchor not in selected:
        row = positions.filter(task_id=anchor).values_list("task_id", "created_at").first()
        if row:
            selected[row[0]] = row[1]

    changed = None
    if since is not None and params.get("worker_available") == str(int(worker["available"])):
        changed = changed_tasks(since, change_cursor)
    ids = set(selected)
    delta = {}
    if changed is not None:
        order = sorted(ids, key=lambda task_id: (selected[task_id], task_id), reverse=True)
        delta["order"] = order
        ids = (ids - known) | (ids & changed) | live_ids
    cards = task_queryset(filtered_tasks.only(*CARD_FIELDS)).filter(pk__in=ids)
    return {
        **board_summary(positions, filtered_tasks, worker, filters, include_github=True),
        "tasks": [card(task, worker) for task in cards],
        "cursors": cursors,
        "change_cursor": change_cursor,
        **delta,
    }


def overview(params):
    view = params.get("view")
    if view in {"board", "summary"}:
        return board_page(params, view)
    base = Task.objects.filter(archived_at__isnull=True)
    if view == "cards":
        base = base.only(*CARD_FIELDS)
    queryset, filters = filtered(task_queryset(base), params)
    tasks = list(queryset)
    worker = worker_status()
    counts = Counter()
    project_activity = {}
    queued = Counter()
    running = Counter()
    for task in tasks:
        run = latest_run(task)
        group = operation_group(task, run)
        counts[group] += 1
        if view == "cards" and task.project_id:
            project_activity.setdefault(str(task.project_id), Counter())[group] += 1
        if run and run.state == "queued":
            queued[run.agent] += 1
        if is_worker_run(run, worker):
            running[run.agent] += 1
    agents = agent_catalog(discover=view != "cards")
    for agent in agents:
        agent["queued"] = queued[agent["id"]]
        agent["running"] = running[agent["id"]]
    if view == "cards":
        task_data = [card(task, worker) for task in tasks]
    else:
        task_data = [
            {**TaskSerializer(task).data, "operations": projection(task, worker)} for task in tasks
        ]
    return {
        **({"read_only": True} if settings.DEMO_MODE else {}),
        **({"project_activity": project_activity} if view == "cards" else {}),
        "tasks": task_data,
        "counts": {group: counts[group] for group in GROUPS},
        "agents": agents,
        "worker": worker,
        "filters": filters,
        "observed_at": timezone.now(),
    }


def current_flow_step(task, run, nodes):
    stage = task.status
    if task.completed_at:
        return {"stage": "retro", "node_id": None} if run and run.stage == "retro" else None
    if stage == "backlog":
        return {"stage": "refine", "node_id": None} if run and run.stage == "refine" else None
    if stage == "final_approval":
        return {"stage": stage, "node_id": stage}
    if run and run.stage == stage and run.state == "succeeded":
        return {"stage": stage, "node_id": f"approve_{stage}"}
    stage_nodes = [node for node in nodes if node.get("stage") == stage]
    return {"stage": stage, "node_id": stage_nodes[0]["id"] if len(stage_nodes) == 1 else None}


def flow_graph(task, runs, decisions, latest, *, find_missing=None):
    snapshot = workflow_snapshot(task)
    nodes, edges = [], []
    cutoff = 0
    for stage in Stage.values:
        run = next((run for run in runs if run.stage == stage and run.sequence > cutoff), None)
        if run is None and find_missing is not None:
            run = find_missing.filter(stage=stage, sequence__gt=cutoff).first()
        if run:
            cutoff = run.sequence
        accepted = bool(
            run
            and any(
                decision.action == "approve" and decision.run_id == run.id for decision in decisions
            )
        )
        procedures = [step for step in snapshot.get("steps", []) if step["stage"] == stage]
        reports = (
            {report["step_id"]: report for report in run.result.get("workflow_steps", [])}
            if run
            else {}
        )
        if procedures:
            for step in procedures:
                report = reports.get(step["id"])
                nodes.append(
                    {
                        "id": step["id"],
                        "label": step["label"],
                        "kind": "procedure",
                        "stage": stage,
                        "agent": run.agent if run else owner_for(task, stage),
                        "state": (
                            "succeeded" if report["outcome"] == "complete" else report["outcome"]
                        )
                        if report
                        else ("not_reported" if run else "planned"),
                        "accepted": accepted,
                        "run_id": str(run.id) if run else None,
                        "evidence": report,
                    }
                )
        else:
            nodes.append(
                {
                    "id": stage,
                    "label": STAGE_LABELS[stage],
                    "kind": "stage",
                    "stage": stage,
                    "agent": run.agent if run else owner_for(task, stage),
                    "state": run.state if run else "planned",
                    "accepted": accepted,
                    "run_id": str(run.id) if run else None,
                }
            )
        nodes.append(
            {
                "id": f"approve_{stage}",
                "label": (
                    {
                        "plan": "Approve investigation plan",
                        "integrate": "Approve findings",
                        "code_review": "Approve decision review",
                    }
                    if snapshot.get("execution_mode") == "decision"
                    else {
                        "plan": "Approve plan",
                        "integrate": "Approve validation",
                        "code_review": "Approve review",
                    }
                )[stage],
                "kind": "gate",
                "agent": "human",
                "state": "accepted"
                if accepted
                else (
                    "waiting"
                    if run and run.state == "succeeded" and task.status == stage
                    else "planned"
                ),
                "run_id": str(run.id) if run else None,
            }
        )
    nodes.append(
        {
            "id": "final_approval",
            "label": snapshot.get("stage_labels", {}).get("final_approval", "Final approval"),
            "kind": "gate",
            "agent": "human",
            "state": "accepted"
            if task.completed_at
            else ("waiting" if task.status == "final_approval" else "planned"),
            "run_id": str(latest.id) if latest else None,
        }
    )
    for source, target in zip(nodes, nodes[1:], strict=False):
        edges.append({"source": source["id"], "target": target["id"], "kind": "forward"})
    work_nodes = [node for node in nodes if node.get("stage", node["id"]) == "integrate"]
    review_nodes = [node for node in nodes if node.get("stage", node["id"]) == "code_review"]
    if work_nodes and review_nodes:
        edges.append(
            {
                "source": review_nodes[-1]["id"],
                "target": work_nodes[0]["id"],
                "kind": "possible_rework",
            }
        )
    for decision in decisions:
        if decision.action == "send_back":
            edges.append(
                {
                    "source": next(
                        (
                            node["id"]
                            for node in reversed(nodes)
                            if node.get("stage", node["id"]) == decision.from_stage
                        ),
                        decision.from_stage,
                    ),
                    "target": next(
                        (
                            node["id"]
                            for node in nodes
                            if node.get("stage", node["id"]) == decision.to_stage
                        ),
                        decision.to_stage,
                    ),
                    "kind": "rework",
                    "decision_id": decision.id,
                }
            )
    return nodes, edges


@lru_cache(maxsize=16)
def recent_history(task, latest, _generation, _database):
    # A task's persisted revision changes whenever historical evidence or finished usage changes.
    decisions = list(task.decisions.all())
    older = (
        list(task.runs.filter(sequence__lt=latest.sequence)[:HISTORY_PAGE_SIZE]) if latest else []
    )
    visible = older[: HISTORY_PAGE_SIZE - 1]
    candidate_runs = [latest, *visible] if latest else []
    nodes, edges = flow_graph(task, candidate_runs, decisions, latest, find_missing=task.runs.all())
    finished = task.runs.filter(started_at__isnull=False, finished_at__isnull=False).only(
        "started_at", "finished_at", "usage"
    )
    return {
        "nodes": nodes,
        "edges": edges,
        "runs": list(RunSerializer(visible, many=True).data),
        "older_before": visible[-1].sequence if len(older) > len(visible) else None,
        "usage_summary": summarize_usage(finished),
        "decisions": list(DecisionSerializer(decisions, many=True).data),
    }


def flow(task, *, recent=False, known_history=None):
    latest = None
    if recent:
        latest = task.runs.first()
        latest_id = str(latest.id) if latest else ""
        generation = (
            task.pk,
            task.revision,
            latest_id,
            latest.state if latest else "",
            latest.started_at if latest else None,
            latest.finished_at if latest else None,
            json.dumps(latest.usage, sort_keys=True) if latest else "",
        )
        token = hashlib.sha256(str(generation).encode()).hexdigest()
        database = connections[task._state.db]
        # A request inside a transaction can see work that later rolls back.
        load = recent_history.__wrapped__ if database.in_atomic_block else recent_history
        history = load(task, latest, generation, database.settings_dict["NAME"])
        unchanged = known_history == token
        history = {
            **history,
            "history_token": token,
            "history_unchanged": unchanged,
            "runs": ([RunSerializer(latest).data] if latest else [])
            + ([] if unchanged else history["runs"]),
            "decisions": [] if unchanged else history["decisions"],
        }
    else:
        runs = list(task.runs.all())
        latest = runs[0] if runs else None
        decisions = list(task.decisions.all())
        nodes, edges = flow_graph(task, runs, decisions, latest)
        history = {
            "nodes": nodes,
            "edges": edges,
            "runs": RunSerializer(runs, many=True).data,
            "usage_summary": summarize_usage(runs),
            "decisions": DecisionSerializer(decisions, many=True).data,
        }
    context = getattr(task, "flow_context", None)
    worker, task_data = context if context else (worker_status(), TaskSerializer(task).data)
    if latest and not hasattr(task, "operation_runs"):
        pending = (
            ConversationRequest.objects.filter(run=latest, expired=False, answer__isnull=True)
            .values_list("id", "created_at")
            .first()
        )
        latest.pending_request, latest.pending_since = pending or (None, None)
        task.operation_runs = [latest]
    operation_state = projection(task, worker)
    return {
        **({"read_only": True} if settings.DEMO_MODE else {}),
        **history,
        "task": {**task_data, "operations": operation_state},
        "task_id": str(task.id),
        "revision": task.revision,
        "latest_run_id": str(latest.id) if latest else None,
        "current_step": current_flow_step(task, latest, history["nodes"]),
        "operations": operation_state,
        "workflow": workflow_snapshot(task),
        "actions": action_descriptors(task, latest),
    }


def flow_etag(task):
    """History mutations bump task revision; live logs need their own content digest.

    Read only the bounded latest log, not every historical result, context and log.
    Heartbeat timestamps are excluded so an idle worker does not invalidate a view.
    """
    run = (
        task.runs.annotate(
            pending_request=Subquery(pending_requests().values("id")[:1]),
            pending_since=Subquery(pending_requests().values("created_at")[:1]),
        )
        .only(
            "task_id",
            "stage",
            "agent",
            "state",
            "sequence",
            "error",
            "cancel_requested",
            "worker_id",
            "activity",
            "live_text",
            "log",
            "cli_version",
            "started_at",
            "finished_at",
            "created_at",
        )
        .first()
    )
    task.operation_runs = [run] if run else []
    worker = worker_status()
    task_data = TaskSerializer(task).data
    task.flow_context = (worker, task_data)
    payload = {
        "task": task_data,
        "request": getattr(run, "pending_request", None),
        "activity": run.activity if run else [],
        "live_text": run.live_text if run else "",
        "log": run.log if run else "",
        "version": run.cli_version if run else "",
        "started": run.started_at if run else None,
        "finished": run.finished_at if run else None,
        "worker": [worker["available"], str(worker["active_run"]), str(worker["worker_id"])],
        "read_only": settings.DEMO_MODE,
        "execution": execution_status(task, run) if task.status == "backlog" else None,
    }
    return (
        '"'
        + hashlib.sha256(json.dumps(payload, sort_keys=True, default=str).encode()).hexdigest()
        + '"'
    )
