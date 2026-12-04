"""Record skills on the catalogue steps that use the corresponding practices."""

from django.db import migrations
from django.utils import timezone

STEP_SKILLS = {
    "plan-execute": {
        "scope": ("grilling", "to-spec"),
        "implement": ("codebase-design", "implement"),
        "validate": ("tdd",),
        "accept": ("code-review",),
    },
    "spec-driven": {
        "specify": ("domain-modeling", "to-spec"),
        "plan": ("grilling", "to-tickets"),
        "implement": ("implement", "tdd"),
        "accept": ("code-review",),
    },
    "test-driven": {
        "agree": ("grilling", "to-spec"),
        "red": ("tdd",),
        "green": ("implement", "tdd"),
        "refactor": ("codebase-design", "tdd"),
        "accept": ("code-review",),
    },
    "diagnose-regression": {
        "reproduce": ("diagnosing-bugs",),
        "diagnose": ("diagnosing-bugs", "triage"),
        "regression": ("tdd",),
        "fix": ("implement",),
        "accept": ("code-review", "diagnosing-bugs"),
    },
    "behavior-preserving-refactor": {
        "baseline": ("codebase-design", "grilling"),
        "cover": ("tdd",),
        "refactor": ("codebase-design", "implement"),
        "accept": ("code-review",),
    },
    "design-validate": {
        "journey": ("grilling", "to-spec"),
        "design": ("prototype", "research"),
        "implement": ("implement",),
        "accept": ("code-review",),
    },
    "accessibility-remediation": {
        "assess": ("research", "triage"),
        "remediate": ("implement",),
        "evaluate": ("tdd",),
        "accept": ("code-review",),
    },
    "staged-migration": {
        "assess": ("codebase-design", "domain-modeling"),
        "rehearse": ("to-spec", "to-tickets"),
        "expand": ("implement",),
        "switch": ("implement", "tdd"),
        "retire": ("code-review",),
    },
    "measure-optimize": {
        "target": ("grilling", "to-spec"),
        "baseline": ("research",),
        "profile": ("diagnosing-bugs",),
        "optimize": ("implement", "tdd"),
        "accept": ("code-review",),
    },
    "security-focused": {
        "assess": ("research", "triage"),
        "plan": ("grilling", "to-spec"),
        "defend": ("implement", "tdd"),
        "accept": ("code-review",),
    },
    "compatibility-upgrade": {
        "assess": ("codebase-design", "research"),
        "baseline": ("tdd",),
        "upgrade": ("implement",),
        "accept": ("code-review",),
    },
    "controlled-operational-change": {
        "assess": ("grilling", "triage"),
        "plan": ("to-spec", "to-tickets"),
        "observe": ("implement",),
        "accept": ("code-review",),
        "recover": ("handoff",),
    },
    "risk-based-testing": {
        "prioritize": ("grilling", "triage"),
        "implement": ("tdd",),
        "prove": ("tdd",),
        "accept": ("code-review",),
    },
    "timeboxed-discovery": {
        "frame": ("grilling",),
        "investigate": ("prototype", "research"),
        "decide": ("domain-modeling",),
        "proceed": ("to-tickets",),
        "clarify": ("grilling",),
        "stop": ("handoff",),
    },
    "incident-response": {
        "assess": ("triage",),
        "contain": ("implement",),
        "recover": ("handoff",),
        "correct": ("diagnosing-bugs", "implement"),
        "follow-up": ("code-review", "to-tickets"),
    },
}


def seed_workflow_skills(apps, schema_editor):
    workflows = apps.get_model("workflows", "WorkflowDefinition")
    defaults = workflows.objects.using(schema_editor.connection.alias).filter(
        pk__in=STEP_SKILLS, graph__isnull=False, graph_revision=1, skill_ids=[]
    )
    updated_at = timezone.now()
    for workflow in defaults:
        nodes = workflow.graph["nodes"]
        skills = STEP_SKILLS[workflow.pk]
        if {node["id"] for node in nodes} != skills.keys() or any(
            "skill_ids" in node for node in nodes
        ):
            continue
        graph = {
            **workflow.graph,
            "nodes": [{**node, "skill_ids": list(skills[node["id"]])} for node in nodes],
        }
        defaults.filter(pk=workflow.pk).update(
            graph=graph, skill_ids=["handoff"], graph_revision=2, graph_updated_at=updated_at
        )


class Migration(migrations.Migration):
    dependencies = [("workflows", "0021_workflow_skill_ids")]
    # The preceding schema supports these assignments. Keep user edits on rollback.
    operations = [migrations.RunPython(seed_workflow_skills, migrations.RunPython.noop)]
