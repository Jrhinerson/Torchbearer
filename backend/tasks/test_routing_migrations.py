import pytest
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.utils import timezone


@pytest.mark.django_db(transaction=True)
def test_upgrade_requires_routing_preserves_runs_and_reopens_unreviewed_tasks():
    executor = MigrationExecutor(connection)
    latest = executor.loader.graph.leaf_nodes()
    old = [("tasks", "0005_agentrun_cli_version_agentrun_input_context_and_more")]
    try:
        # Rebuild the historical schema from a shared baseline. Rolling back only
        # one sibling branch can leave SQLite table state from the other branch.
        executor.migrate([("tasks", None), ("projects", None)])
        executor = MigrationExecutor(connection)
        executor.migrate(old)
        apps = executor.loader.project_state(old).apps
        Task = apps.get_model("tasks", "Task")
        Run = apps.get_model("tasks", "AgentRun")
        Assignment = apps.get_model("tasks", "ColumnAssignment")
        Assignment.objects.create(stage="plan", agent="claude")
        backlog = Task.objects.create(title="Old backlog")
        active = Task.objects.create(title="Old queue", status="plan")
        queued = Run.objects.create(task=active, stage="plan", agent="claude", sequence=1)
        final = Task.objects.create(title="Old final", status="final_approval", revision=9)
        test = Run.objects.create(
            task=final, stage="test", agent="pi", sequence=1, state="succeeded"
        )
        completed = Task.objects.create(
            title="Approved",
            status="final_approval",
            completed_at=timezone.now(),
            revision=5,
        )
        executor = MigrationExecutor(connection)
        executor.migrate(latest)
        apps = executor.loader.project_state(latest).apps
        Task = apps.get_model("tasks", "Task")
        Run = apps.get_model("tasks", "AgentRun")
        for identity in [backlog.id, active.id, final.id, completed.id]:
            task = Task.objects.get(pk=identity)
            assert task.routing_mode is None and task.frontier_agent is None
        assert Run.objects.get(pk=queued.id).agent == "claude"
        assert Run.objects.get(pk=queued.id).state == "queued"
        assert Run.objects.get(pk=test.id).stage == "test"
        assert Task.objects.get(pk=final.id).status == "integrate"
        assert Task.objects.get(pk=final.id).revision == 11
        assert Task.objects.get(pk=completed.id).status == "final_approval"
        assert Task.objects.get(pk=completed.id).revision == 5
        assert Task.objects.get(pk=completed.id).completed_at == completed.completed_at
        assert "tasks_columnassignment" not in connection.introspection.table_names()
    finally:
        MigrationExecutor(connection).migrate(latest)


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("branch", ["projects", "routing"])
def test_merge_upgrades_either_feature_branch_without_losing_task_settings(branch):
    executor = MigrationExecutor(connection)
    latest = executor.loader.graph.leaf_nodes()
    old = [
        (
            "tasks",
            "0006_merge_projects_and_workflow"
            if branch == "projects"
            else "0008_remove_column_routing",
        )
    ]
    try:
        executor.migrate([("tasks", None), ("projects", None)])
        executor = MigrationExecutor(connection)
        executor.migrate(old)
        apps = executor.loader.project_state(old).apps
        Repository = apps.get_model("tasks", "Repository")
        Task = apps.get_model("tasks", "Task")
        Run = apps.get_model("tasks", "AgentRun")
        repository = Repository.objects.create(name="Saved source", path="C:/migration/source")
        fields = {"repository": repository, "status": "plan"}
        if branch == "projects":
            Project = apps.get_model("projects", "Project")
            fields["project"] = Project.objects.create(
                name="Preserved project",
                path=repository.path,
                archived=True,
            )
        else:
            fields.update(routing_mode="hybrid", frontier_agent="claude")
        task = Task.objects.create(title="Preserved task", **fields)
        run = Run.objects.create(task=task, stage="plan", agent="claude", sequence=1)
        executor = MigrationExecutor(connection)
        executor.migrate(latest)
        apps = executor.loader.project_state(latest).apps
        saved = apps.get_model("tasks", "Task").objects.get(pk=task.pk)
        project = apps.get_model("projects", "Project").objects.get(pk=saved.project_id)
        assert saved.repository_id == repository.id
        assert saved.status == "plan"
        assert project.path == repository.path
        if branch == "projects":
            assert saved.routing_mode is None and saved.frontier_agent is None
            assert project.name == "Preserved project" and project.removed
        else:
            assert saved.routing_mode == "frontier" and saved.frontier_agent == "claude"
        saved_run = apps.get_model("tasks", "AgentRun").objects.get(pk=run.pk)
        assert saved_run.agent == "claude" and saved_run.state == "queued"
    finally:
        MigrationExecutor(connection).migrate(latest)


def sqlite_triggers():
    with connection.cursor() as cursor:
        cursor.execute("SELECT name, sql FROM sqlite_master WHERE type = 'trigger'")
        return dict(cursor.fetchall())


@pytest.mark.django_db(transaction=True)
def test_retiring_hybrid_preserves_routing_history_and_board_triggers():
    executor = MigrationExecutor(connection)
    latest = executor.loader.graph.leaf_nodes()
    before = [
        ("projects", "0006_github_project_defaults"),
        ("tasks", "0030_merge_github_operations"),
    ]
    after = [
        ("projects", "0007_remove_hybrid_routing"),
        ("tasks", "0031_remove_hybrid_routing"),
    ]
    try:
        old = executor.migrate(before).apps
        triggers = sqlite_triggers()
        Project = old.get_model("projects", "Project")
        Task = old.get_model("tasks", "Task")
        now = timezone.now()
        for mode, agent in [
            ("hybrid", "claude"),
            ("hybrid", None),
            ("frontier", "opencode"),
            ("local_only", None),
            (None, None),
        ]:
            name = f"{mode}-{agent}"
            project = Project.objects.create(
                name=name,
                path=name,
                path_key=name,
                revision=4,
                default_routing_mode=mode,
                default_frontier_agent=agent,
                archived_at=now if mode == "hybrid" and agent is None else None,
            )
            if mode == "hybrid" and agent is None:
                continue
            Task.objects.create(
                title=name, project=project, routing_mode=mode, frontier_agent=agent
            )
        task = Task.objects.get(routing_mode="hybrid")
        task.status = "integrate"
        task.revision = 7
        task.workflow_snapshot = {"key": "saved-workflow"}
        task.chat_settings = {"code_review": {"agent": "codex"}}
        task.save()
        session = old.get_model("tasks", "AgentSession").objects.create(
            task=task, stage="integrate", agent="pi", scope_key="existing"
        )
        run = old.get_model("tasks", "AgentRun").objects.create(
            task=task,
            stage="integrate",
            agent="pi",
            sequence=1,
            session=session,
            execution_settings={"agent": "pi"},
        )
        Task.objects.create(
            title="Archived",
            routing_mode="hybrid",
            frontier_agent="antigravity",
            status="final_approval",
            completed_at=now,
            archived_at=now,
        )
        expected_tasks = list(Task.objects.order_by("pk").values())
        expected_projects = list(Project.objects.order_by("pk").values())
        for row in expected_tasks:
            if row["routing_mode"] == "hybrid":
                row["routing_mode"] = "frontier"
        for row in expected_projects:
            if row["default_routing_mode"] == "hybrid":
                row["default_routing_mode"] = "frontier"

        # Rolling the schema back must not guess which Frontier rows used to be Hybrid.
        for targets in [after, before]:
            apps = MigrationExecutor(connection).migrate(targets).apps
            assert sqlite_triggers() == triggers
            Task = apps.get_model("tasks", "Task")
            Project = apps.get_model("projects", "Project")
            assert list(Task.objects.order_by("pk").values()) == expected_tasks
            assert list(Project.objects.order_by("pk").values()) == expected_projects
            run.refresh_from_db()
            assert (run.state, run.agent, run.session_id) == ("queued", "pi", session.pk)
            assert run.execution_settings == {"agent": "pi"}
            positions = apps.get_model("tasks", "BoardPosition").objects
            changes = apps.get_model("tasks", "OperationsChange").objects
            assert positions.get(task_id=task.pk).group == "active"
            probe = Task.objects.create(title="Check board updates")
            assert positions.get(task_id=probe.pk).group == "backlog"
            assert changes.filter(task_id=probe.pk).exists()
            probe.delete()
    finally:
        MigrationExecutor(connection).migrate(latest)
