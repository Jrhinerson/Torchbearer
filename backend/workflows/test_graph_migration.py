from copy import deepcopy
from importlib import import_module

import pytest
from django.apps import apps
from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.urls import reverse

from .graph import graph_projection, ordered_nodes, validate_graph
from .models import WorkflowDefinition, WorkType

# Each map is checked on a real upgrade from the pre-graph catalogue.
AUTHORED_GRAPHS = {
    "plan-execute": (
        "scope",
        ("accept",),
        ("applicable documentation builds", "approve the brief plan"),
    ),
    "spec-driven": (
        "specify",
        ("accept",),
        ("contract", "representative environment"),
    ),
    "test-driven": (
        "agree",
        ("accept",),
        ("intended behavioral reason", "refactoring"),
    ),
    "diagnose-regression": (
        "reproduce",
        ("accept",),
        ("detects the reported failure", "original reproduction"),
    ),
    "behavior-preserving-refactor": (
        "baseline",
        ("accept",),
        ("characterization tests", "public interfaces"),
    ),
    "design-validate": (
        "journey",
        ("accept",),
        ("mockup or prototype", "keyboard access"),
    ),
    "accessibility-remediation": (
        "assess",
        ("accept",),
        ("automated accessibility", "assistive technology"),
    ),
    "staged-migration": (
        "assess",
        ("retire",),
        ("representative existing data", "destructive retirement"),
    ),
    "measure-optimize": (
        "target",
        ("accept",),
        ("comparable conditions", "correctness"),
    ),
    "security-focused": (
        "assess",
        ("accept",),
        ("defensive regression", "documented remaining risk"),
    ),
    "compatibility-upgrade": (
        "assess",
        ("accept",),
        ("supported environments", "regression and build"),
    ),
    "controlled-operational-change": (
        "assess",
        (
            "accept",
            "recover",
        ),
        ("rehearse the recovery", "approve rollout continuation"),
    ),
    "risk-based-testing": (
        "prioritize",
        ("accept",),
        ("meaningful failure", "reliability"),
    ),
    "timeboxed-discovery": (
        "frame",
        (
            "proceed",
            "clarify",
            "stop",
        ),
        ("architectural decision record", "reversibility"),
    ),
    "incident-response": (
        "assess",
        ("follow-up",),
        ("monitor stability", "durable correction"),
    ),
}


def test_first_graph_preserves_documentation_practices(catalogue):
    workflow = WorkflowDefinition.objects.get(pk="plan-execute")
    graph = validate_graph(workflow.graph)
    assert [node["id"] for node in ordered_nodes(graph)] == [
        "scope",
        "implement",
        "validate",
        "accept",
    ]
    assert workflow.graph_revision == 2 and workflow.graph_updated_at is not None
    assert workflow.skill_ids == ["handoff"]
    assert graph["nodes"][0]["skill_ids"] == ["grilling", "to-spec"]
    projection = graph_projection(graph)
    assert len(projection["approval_points"]) == 2
    assert "documentation builds" in projection["validation"][-1]
    assert "When relevant: For documentation changes." in projection["validation"][-1]
    assert any("audience" in req["description"] for req in graph["nodes"][0]["requirements"])


def test_reseeding_and_rollback_preserve_user_edits(catalogue):
    migration = import_module("workflows.migrations.0005_plan_execute_graph")
    snapshot = list(WorkType.objects.values())
    workflow = WorkflowDefinition.objects.get(pk="plan-execute")
    graph = deepcopy(workflow.graph)
    graph["nodes"][0]["title"] = "Edited scope"
    revision = workflow.graph_revision + 1
    WorkflowDefinition.objects.filter(pk=workflow.pk).update(graph=graph, graph_revision=revision)
    migration.seed_graph(apps, connection.schema_editor())
    migration.unseed_graph(apps, connection.schema_editor())
    workflow.refresh_from_db()
    assert workflow.graph == graph and workflow.graph_revision == revision
    assert list(WorkType.objects.values()) == snapshot


@pytest.mark.django_db(transaction=True)
def test_graph_upgrade_and_rollback_preserve_assignments(client):
    executor = MigrationExecutor(connection)
    latest = executor.loader.graph.leaf_nodes()
    before_skills = [node for node in latest if node[0] != "workflows"]
    before_skills.append(("workflows", "0021_workflow_skill_ids"))
    before = [node for node in latest if node[0] not in {"workflows", "tasks", "projects"}]
    before.append(("projects", "0003_project_clone_operations"))
    before.append(("tasks", "0011_support_actions"))
    before.append(("workflows", "0003_consolidate_workflows"))
    try:
        executor.migrate(before)
        old_apps = executor.loader.project_state(before).apps
        seed = import_module("workflows.migrations.0002_seed_catalogue")
        seed.seed_catalogue(old_apps, connection.schema_editor())
        merge = import_module("workflows.migrations.0003_consolidate_workflows")
        merge.consolidate_catalogue(old_apps, connection.schema_editor())
        old_types = old_apps.get_model("workflows", "WorkType")
        old_types.objects.filter(pk="maintenance").update(
            assigned_workflow_id="test-driven", revision=12
        )
        snapshot = list(old_types.objects.values())
        MigrationExecutor(connection).migrate(before_skills)
        assert list(WorkType.objects.values()) == snapshot

        summaries = {item["key"]: item for item in client.get(reverse("workflow-list")).json()}
        assert {
            key for key, item in summaries.items() if item["has_graph"]
        } == AUTHORED_GRAPHS.keys()
        for key, (entry, terminals, evidence) in AUTHORED_GRAPHS.items():
            response = client.get(reverse("workflow-graph", kwargs={"key": key}))
            assert response.status_code == 200
            detail = response.json()
            assert detail["revision"] == 1 and detail["updated_at"]
            assert detail["skill_ids"] == []
            graph = validate_graph(detail["graph"])
            assert graph["entry_node_id"] == entry
            outgoing = {edge["source"] for edge in graph["edges"]}
            assert (
                tuple(node["id"] for node in ordered_nodes(graph) if node["id"] not in outgoing)
                == terminals
            )
            assert all(node["outputs"] for node in graph["nodes"])
            projection = graph_projection(graph)
            assert all(projection.values())
            for field, values in projection.items():
                assert summaries[key][field] == values
            requirements = [
                item["description"].lower()
                for node in graph["nodes"]
                for item in node["requirements"]
            ]
            for fragment in evidence:
                assert any(fragment in description for description in requirements), (
                    key,
                    fragment,
                )

        edited = WorkflowDefinition.objects.get(pk="spec-driven")
        edited.graph["nodes"][0]["title"] = "Edited specification"
        edited.graph_revision = 2
        edited.save(update_fields=["graph", "graph_revision"])

        merged = [node for node in latest if node[0] != "workflows"]
        merged.append(("workflows", "0006_merge_graph_and_profiles"))
        MigrationExecutor(connection).migrate(merged)
        assert set(
            WorkflowDefinition.objects.filter(graph__isnull=False).values_list("key", flat=True)
        ) == {"plan-execute", "spec-driven"}
        assert list(WorkType.objects.values()) == snapshot

        MigrationExecutor(connection).migrate(before_skills)
        saved = WorkflowDefinition.objects.get(pk=edited.pk)
        assert (saved.graph, saved.graph_revision, saved.graph_updated_at) == (
            edited.graph,
            edited.graph_revision,
            edited.graph_updated_at,
        )
        assert list(WorkType.objects.values()) == snapshot

        saved.skill_ids = ["research"]
        saved.graph["nodes"][0]["skill_ids"] = []
        saved.save(update_fields=["skill_ids", "graph"])
        MigrationExecutor(connection).migrate(latest)
        assert list(WorkType.objects.values()) == snapshot
        customized = WorkflowDefinition.objects.get(pk=saved.pk)
        assert customized.graph == saved.graph
        assert customized.skill_ids == ["research"]
        assert customized.graph_revision == saved.graph_revision
        for workflow in WorkflowDefinition.objects.exclude(pk=saved.pk):
            assert workflow.graph_revision == 2
            assert workflow.skill_ids == ["handoff"]
            assert all(node["skill_ids"] for node in validate_graph(workflow.graph)["nodes"])
    finally:
        MigrationExecutor(connection).migrate(latest)
