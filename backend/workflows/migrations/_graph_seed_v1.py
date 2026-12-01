"""Frozen schema-v1 builders and data operations for authored catalogue graphs."""

from functools import partial

from django.db import migrations
from django.utils import timezone


def requirement(id, description, *, kind="requirement", when=None):
    item = {
        "id": id,
        "description": description,
        "kind": kind,
        "applicability": "when_relevant" if when else "always",
    }
    if when:
        item["applicability_note"] = when
    return item


def step(id, title, description, *, column, requirements, outputs, row=0, iteration_note=""):
    return {
        "id": id,
        "title": title,
        "description": description,
        "requirements": [{**item, "id": f"{id}-{item['id']}"} for item in requirements],
        "outputs": outputs,
        "iteration_note": iteration_note,
        "position": {"x": 400 * column, "y": 60 + 320 * row},
    }


def definition(nodes, transitions):
    return {
        "schema_version": 1,
        "entry_node_id": nodes[0]["id"],
        "nodes": nodes,
        "edges": [
            {
                "id": f"{source}-{target}",
                "source": source,
                "target": target,
                "condition": condition,
            }
            for source, target, condition in transitions
        ],
    }


def seed_graph(apps, schema_editor, *, key, graph):
    workflows = apps.get_model("workflows", "WorkflowDefinition")
    workflows.objects.using(schema_editor.connection.alias).filter(
        pk=key, graph__isnull=True
    ).update(graph=graph, graph_revision=1, graph_updated_at=timezone.now())


def unseed_graph(apps, schema_editor, *, key, graph):
    workflows = apps.get_model("workflows", "WorkflowDefinition")
    workflows.objects.using(schema_editor.connection.alias).filter(
        pk=key, graph=graph, graph_revision=1
    ).update(graph=None, graph_revision=0, graph_updated_at=None)


def seed_operation(key, graph):
    return migrations.RunPython(
        partial(seed_graph, key=key, graph=graph),
        partial(unseed_graph, key=key, graph=graph),
    )
