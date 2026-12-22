import uuid

import pytest
from django.db import transaction
from django.utils import timezone
from rest_framework.test import APIClient
from workflows.profiles import built_in_profile

from .models import (
    AgentRun,
    ConversationRequest,
    Decision,
    GitHubPullRequest,
    OperationsChange,
    Task,
    WorkerStatus,
)

pytestmark = pytest.mark.django_db


@pytest.mark.parametrize(
    ("stage", "state", "completed", "group", "reason"),
    [
        ("backlog", None, False, "backlog", "Ready"),
        ("backlog", "queued", False, "active", "Queued"),
        ("backlog", "succeeded", False, "needs_you", "Review refinement"),
        ("plan", "blocked", False, "needs_you", "Answer or resolve blocker"),
        ("plan", "succeeded", False, "needs_you", "Approve plan"),
        ("integrate", "succeeded", False, "needs_you", "Approve validation"),
        ("code_review", "failed", False, "needs_you", "Review failure"),
        ("integrate", "cancelled", False, "needs_you", "Retry or revise"),
        ("integrate", "interrupted", False, "needs_you", "Review interrupted work"),
        ("final_approval", "succeeded", False, "needs_you", "Give final approval"),
        ("final_approval", "running", True, "done", "Approved"),
    ],
)
def test_board_grouping(stage, state, completed, group, reason):
    task = Task.objects.create(
        title="Example", status=stage, completed_at=timezone.now() if completed else None
    )
    if state:
        AgentRun.objects.create(
            task=task,
            stage="refine" if stage == "backlog" else stage,
            state=state,
            agent="codex",
            sequence=1,
        )
    response = APIClient().get("/api/v1/operations/")
    assert response.status_code == 200
    data = response.json()
    assert data["counts"][group] == 1
    assert data["tasks"][0]["operations"]["group"] == group
    assert data["tasks"][0]["operations"]["reason"].startswith(reason)
    board = APIClient().get("/api/v1/operations/?view=board").json()
    assert board["counts"] == data["counts"]
    assert board["tasks"][0]["operations"] == data["tasks"][0]["operations"]


def test_counts_filters_and_query_count(django_assert_num_queries):
    for index in range(12):
        task = Task.objects.create(title=f"Task {index}")
        AgentRun.objects.create(task=task, stage="plan", agent="pi", state="failed", sequence=1)
    client = APIClient()
    with django_assert_num_queries(3):
        data = client.get("/api/v1/operations/?q=Task%201&project=none").json()
    assert len(data["tasks"]) == 3
    assert data["counts"]["needs_you"] == 3
    assert data["filters"] == {"q": "Task 1", "project": "none"}
    assert client.get("/api/v1/operations/?project=invalid").status_code == 400


def test_only_recorded_worker_run_is_running():
    task = Task.objects.create(title="Running", status="plan")
    run = AgentRun.objects.create(
        task=task, stage="plan", agent="codex", state="running", sequence=1
    )
    client = APIClient()
    assert not client.get("/api/v1/operations/").json()["tasks"][0]["operations"]["running"]
    WorkerStatus.objects.create(
        id=1, worker_id=uuid.uuid4(), heartbeat=timezone.now(), active_run=run
    )
    data = client.get("/api/v1/operations/").json()
    assert data["tasks"][0]["operations"]["running"]
    assert next(agent for agent in data["agents"] if agent["id"] == "codex")["running"] == 1


def test_compact_operations_views_preserve_counts_and_card_state(django_assert_num_queries):
    task = Task.objects.create(title="Compact card", description="Full description", status="plan")
    AgentRun.objects.create(task=task, sequence=1, stage="plan", agent="codex", state="queued")
    client = APIClient()
    endpoint = "/api/v1/operations/?project=none"
    full = client.get(endpoint).json()
    with django_assert_num_queries(3):
        cards = client.get(endpoint + "&view=cards").json()
    with django_assert_num_queries(4):
        summary = client.get(endpoint + "&view=summary").json()

    for name in ("counts", "worker", "filters"):
        assert cards[name] == summary[name] == full[name]
    assert cards["agents"] == summary["agents"]
    assert all("models" in agent for agent in full["agents"])
    assert all("models" not in agent for agent in summary["agents"])
    assert "tasks" not in summary
    assert cards["tasks"][0]["operations"] == full["tasks"][0]["operations"]
    assert cards["tasks"][0]["latest_run"]["state"] == "queued"
    assert "description" not in cards["tasks"][0]
    assert full["tasks"][0]["description"] == "Full description"


def test_board_pages_keep_totals_and_stable_order_after_insert():
    tasks = Task.objects.bulk_create(Task(title=f"Page task {index}") for index in range(29))
    Task.objects.filter(pk__in=[task.pk for task in tasks]).update(created_at=timezone.now())
    ordered = [str(task.pk) for task in sorted(tasks, key=lambda task: task.pk, reverse=True)]
    client = APIClient()
    endpoint = "/api/v1/operations/"
    first = client.get(endpoint, {"view": "board"}).json()
    assert first["counts"]["backlog"] == 29
    assert [row["id"] for row in first["tasks"]] == ordered[:24]
    Task.objects.create(title="Inserted while paging")
    second = client.get(
        endpoint, {"view": "board", "group": "backlog", "cursor": first["cursors"]["backlog"]}
    ).json()
    assert second["counts"]["backlog"] == 30
    assert [row["id"] for row in second["tasks"]] == ordered[24:]
    assert second["cursors"] == {}
    anchored = client.get(endpoint, {"view": "board", "anchor": ordered[-1]}).json()
    assert anchored["tasks"][-1]["id"] == ordered[-1]


def test_board_deltas_include_the_moved_card_and_the_new_page_boundary():
    tasks = Task.objects.bulk_create(Task(title=f"Delta task {index}") for index in range(28))
    client = APIClient()
    endpoint = "/api/v1/operations/"
    first = client.get(endpoint, {"view": "board"}).json()
    known = {row["id"]: row for row in first["tasks"]}
    params = {
        "view": "board",
        "since": first["change_cursor"],
        "known": ",".join(known),
        "worker_available": "0",
    }
    unchanged = client.get(endpoint, params).json()
    assert unchanged["tasks"] == [] and unchanged["order"] == list(known)

    moved = tasks[-1]
    Task.objects.filter(pk=moved.pk).update(completed_at=timezone.now())
    delta = client.get(endpoint, params).json()
    snapshot = client.get(endpoint, {"view": "board"}).json()
    assert {row["id"] for row in delta["tasks"]} == {str(moved.pk), str(tasks[3].pk)}
    assert delta["counts"] == snapshot["counts"]
    known.update({row["id"]: row for row in delta["tasks"]})
    assert [known[identifier] for identifier in delta["order"]] == snapshot["tasks"]

    moved.delete()
    removed = client.get(endpoint, params).json()
    assert str(moved.pk) not in removed["order"]
    assert removed["counts"]["done"] == 0
    OperationsChange.objects.filter(pk__gt=params["since"]).order_by("id").first().delete()
    reset = client.get(endpoint, params).json()
    assert (
        "order" not in reset
        and reset["tasks"] == client.get(endpoint, {"view": "board"}).json()["tasks"]
    )


def test_pending_question_moves_card_and_updates_board_delta():
    task = Task.objects.create(title="Waiting for an answer", status="plan")
    run = AgentRun.objects.create(
        task=task, stage="plan", agent="codex", state="running", sequence=1
    )
    client = APIClient()
    endpoint = "/api/v1/operations/"
    initial = client.get(endpoint, {"view": "board"}).json()
    assert initial["counts"]["active"] == 1
    request = ConversationRequest.objects.create(run=run, kind="question", title="Which option?")
    params = {"view": "board", "known": str(task.id), "worker_available": "0"}
    waiting = client.get(endpoint, {**params, "since": initial["change_cursor"]}).json()
    assert waiting["counts"]["needs_you"] == 1
    assert waiting["counts"]["active"] == 0
    assert waiting["tasks"][0]["operations"]["request_id"] == str(request.id)
    assert waiting["tasks"][0]["operations"]["group"] == "needs_you"
    request.answer = {"choice": "one"}
    request.save(update_fields=["answer"])
    resumed = client.get(endpoint, {**params, "since": waiting["change_cursor"]}).json()
    assert resumed["counts"]["active"] == 1
    assert resumed["counts"]["needs_you"] == 0
    assert resumed["tasks"][0]["operations"]["request_id"] is None


def test_github_changes_update_paged_board_and_archives_remove_cards():
    task = Task.objects.create(
        title="Merged work",
        completed_at=timezone.now(),
        github_repository="acme/tools",
        github_issue_number=1,
    )
    client = APIClient()
    endpoint = "/api/v1/operations/"
    params = {"view": "board", "known": str(task.pk), "worker_available": "0"}
    initial = client.get(endpoint, {"view": "board"}).json()
    assert initial["counts"]["done"] == 1

    Task.objects.filter(pk=task.pk).update(github_issue_version="issue")
    issue_update = client.get(endpoint, {**params, "since": initial["change_cursor"]}).json()
    assert issue_update["github_update_count"] == 1
    assert issue_update["tasks"][0]["github_issue_version"] == "issue"

    pull = GitHubPullRequest.objects.create(
        task=task, repository="acme/tools", repository_id=1, number=2, state="merged"
    )
    GitHubPullRequest.objects.filter(pk=pull.pk).update(
        failed=True, version="check", completed_from_merge=True
    )
    failure = client.get(endpoint, {**params, "since": issue_update["change_cursor"]}).json()
    assert failure["counts"]["needs_you"] == 1
    assert failure["counts"]["done"] == 0
    assert failure["github_update_count"] == 1
    assert failure["tasks"][0]["operations"]["reason"] == "GitHub check failed"
    assert failure["tasks"][0]["github_pull"]["version"] == "check"
    assert "github_issue_current" not in failure["tasks"][0]

    GitHubPullRequest.objects.filter(pk=pull.pk).update(reviewed="check")
    reviewed = client.get(endpoint, {**params, "since": failure["change_cursor"]}).json()
    assert reviewed["counts"]["done"] == 1
    assert reviewed["tasks"][0]["operations"]["reason"] == "Merged on GitHub"

    Task.objects.filter(pk=task.pk).update(archived_at=timezone.now())
    archived = client.get(endpoint, {**params, "since": reviewed["change_cursor"]}).json()
    assert archived["order"] == []
    assert archived["github_update_count"] == 0
    assert not any(client.get(endpoint, {"view": "summary"}).json()["counts"].values())


def test_operations_change_stream_replays_only_committed_changes():
    client = APIClient()
    task = Task.objects.create(title="Before change")
    task_id = task.pk
    cursor = client.get("/api/v1/operations/?view=board").json()["change_cursor"]
    with transaction.atomic():
        Task.objects.filter(pk=task_id).update(title="Rolled back")
        transaction.set_rollback(True)
    assert not OperationsChange.objects.filter(pk__gt=cursor).exists()

    Task.objects.filter(pk=task_id).update(title="Committed")
    task.delete()
    response = client.get(f"/api/v1/operations/events/?after={cursor}")
    stream = iter(response.streaming_content)
    try:
        assert next(stream).startswith(b"retry:")
        frame = next(stream).decode()
        assert "event: change" in frame
        assert f'["{task_id}", false]' in frame
        assert f'["{task_id}", true]' in frame
    finally:
        response.close()


def test_large_board_and_sidebar_keep_bounded_query_and_response_cost(
    django_assert_max_num_queries,
):
    tasks = Task.objects.bulk_create(
        Task(
            title=f"Large board task {index}",
            description="L" * 8_000,
            status=("backlog", "plan", "plan", "final_approval")[index % 4],
            completed_at=timezone.now() if index % 4 == 3 else None,
        )
        for index in range(240)
    )
    AgentRun.objects.bulk_create(
        AgentRun(task=task, sequence=1, stage="plan", agent="codex", state="queued")
        for task in tasks[1::4]
    )
    client = APIClient()
    with django_assert_max_num_queries(10):
        board = client.get("/api/v1/operations/?view=board")
    with django_assert_max_num_queries(4):
        summary = client.get("/api/v1/operations/?view=summary")

    assert board.status_code == summary.status_code == 200
    assert len(board.json()["tasks"]) == 96
    assert (
        board.json()["counts"]
        == summary.json()["counts"]
        == dict.fromkeys(("backlog", "active", "needs_you", "done"), 60)
    )
    assert len(board.content) < 100 * 1024
    assert len(summary.content) < 8 * 1024


def test_handoff_identifies_receiving_agent_instead_of_previous_author():
    task = Task.objects.create(
        title="Hand off to Pi", status="integrate", chat_settings={"integrate": {"agent": "pi"}}
    )
    AgentRun.objects.create(task=task, stage="plan", agent="codex", state="succeeded", sequence=1)
    data = APIClient().get("/api/v1/operations/").json()
    assert data["tasks"][0]["operations"]["agent"] == "pi"


@pytest.mark.parametrize(
    ("stage", "run_stage", "state", "completed", "profile", "expected"),
    [
        ("backlog", None, None, False, None, None),
        ("backlog", "refine", "running", False, None, ("refine", None)),
        ("plan", "plan", "queued", False, None, ("plan", "plan")),
        ("plan", "plan", "blocked", False, None, ("plan", "plan")),
        ("plan", "plan", "running", False, "timeboxed-discovery", ("plan", "question")),
        ("plan", "plan", "succeeded", False, None, ("plan", "approve_plan")),
        ("integrate", "plan", "succeeded", False, None, ("integrate", "integrate")),
        ("integrate", "integrate", "running", False, "plan-execute", ("integrate", None)),
        (
            "final_approval",
            "code_review",
            "succeeded",
            False,
            None,
            ("final_approval", "final_approval"),
        ),
        ("final_approval", "code_review", "succeeded", True, None, None),
        ("final_approval", "retro", "running", True, None, ("retro", None)),
    ],
)
def test_flow_current_step(stage, run_stage, state, completed, profile, expected):
    task = Task.objects.create(
        title="Current step",
        status=stage,
        completed_at=timezone.now() if completed else None,
        workflow_snapshot={"name": profile, **built_in_profile(profile)} if profile else {},
    )
    if run_stage:
        AgentRun.objects.create(task=task, stage=run_stage, state=state, agent="codex", sequence=1)
    data = APIClient().get(f"/api/v1/tasks/{task.id}/flow/").json()
    expected_step = {"stage": expected[0], "node_id": expected[1]} if expected else None
    assert data["current_step"] == expected_step


def test_flow_does_not_reuse_old_review_after_revision():
    task = Task.objects.create(title="Rework", status="integrate")
    for sequence, stage in [(1, "plan"), (2, "integrate"), (3, "code_review"), (4, "integrate")]:
        run = AgentRun.objects.create(
            task=task,
            sequence=sequence,
            stage=stage,
            agent="codex",
            state="succeeded" if sequence < 4 else "failed",
        )
        if sequence < 3:
            Decision.objects.create(
                task=task,
                run=run,
                action="approve",
                from_stage=stage,
                to_stage="integrate",
                task_revision=sequence,
            )
    data = APIClient().get(f"/api/v1/tasks/{task.id}/flow/").json()
    assert data["revision"] == task.revision
    assert data["current_step"] == {"stage": "integrate", "node_id": "integrate"}
    assert next(node for node in data["nodes"] if node["id"] == "integrate")["state"] == "failed"
    assert next(node for node in data["nodes"] if node["id"] == "code_review")["state"] == "planned"
    assert len(data["runs"]) == 4
    assert "retry" in [action["action"] for action in data["actions"]]


def test_missing_routing_needs_attention_and_history_404():
    Task.objects.create(title="Choose routing", routing_mode=None, frontier_agent=None)
    client = APIClient()
    assert client.get("/api/v1/operations/").json()["counts"]["needs_you"] == 1
    assert client.get(f"/api/v1/tasks/{uuid.uuid4()}/flow/").status_code == 404


@pytest.mark.parametrize(
    ("stage", "run_stage", "state", "action", "label"),
    [
        ("plan", "plan", "failed", "retry", "Retry reply"),
        ("backlog", "refine", "failed", "refine", "Retry refinement"),
        ("backlog", "refine", "blocked", "refine", "Answer question"),
        ("plan", "plan", "blocked", "plan_message", "Answer question"),
        ("integrate", "integrate", "running", "cancel", "Stop reply"),
    ],
)
def test_inspector_recovery_descriptors(stage, run_stage, state, action, label):
    task = Task.objects.create(title="Recover", status=stage)
    AgentRun.objects.create(task=task, stage=run_stage, state=state, agent="codex", sequence=1)
    flow = APIClient().get(f"/api/v1/tasks/{task.id}/flow/").json()
    descriptor = next(item for item in flow["actions"] if item["action"] == action)
    assert descriptor["label"] == label
    assert descriptor["enabled"] == (action != "refine")
