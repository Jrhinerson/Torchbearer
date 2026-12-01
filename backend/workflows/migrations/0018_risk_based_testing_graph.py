"""Seed the authored risk-based testing workflow catalogue graph."""

from django.db import migrations

from ._graph_seed_v1 import definition, requirement, seed_operation, step

GRAPH = definition(
    [
        step(
            "prioritize",
            "Agree risks and coverage",
            "Identify important uncovered behavior and rank the gaps by impact and likelihood.",
            column=0,
            requirements=[
                requirement(
                    "boundaries",
                    "Choose test boundaries and scenarios that address the priority risks.",
                ),
                requirement(
                    "approve", "Agree the priority risks and coverage scope.", kind="approval"
                ),
            ],
            outputs=["Risk and coverage assessment with agreed test boundaries"],
        ),
        step(
            "implement",
            "Implement focused tests",
            "Add focused tests for the selected behavior and boundaries.",
            column=1,
            requirements=[
                requirement(
                    "signals", "Use clear assertions that report meaningful behavior failures."
                ),
            ],
            outputs=["Targeted tests for the prioritized coverage gaps"],
        ),
        step(
            "prove",
            "Prove failure detection",
            "Show the tests distinguish broken behavior from correct behavior.",
            column=2,
            requirements=[
                requirement(
                    "failure",
                    (
                        "Demonstrate that the tests detect a meaningful failure and pass against "
                        "the intended behavior."
                    ),
                    kind="validation",
                ),
                requirement(
                    "repeat",
                    "Repeat the tests under relevant conditions and record consistency.",
                    kind="validation",
                    when="The checks have a risk of intermittent failures.",
                ),
            ],
            outputs=["Meaningful failure-detection evidence and applicable repeat-run results"],
        ),
        step(
            "accept",
            "Review reliability and accept",
            "Review the tests' coverage, reliability, and maintenance cost.",
            column=3,
            requirements=[
                requirement(
                    "review",
                    "Record remaining coverage gaps and any reliability or maintenance trade-offs.",
                ),
                requirement(
                    "approve", "Accept the coverage and reliability evidence.", kind="approval"
                ),
            ],
            outputs=["Accepted tests and coverage and reliability review"],
        ),
    ],
    [
        ("prioritize", "implement", "Risks agreed"),
        ("implement", "prove", "Tests ready"),
        ("prove", "accept", "Detection shown"),
    ],
)


class Migration(migrations.Migration):
    dependencies = [("workflows", "0017_controlled_operational_change_graph")]
    operations = [seed_operation("risk-based-testing", GRAPH)]
