"""Seed the authored behavior-preserving refactoring workflow catalogue graph."""

from django.db import migrations

from ._graph_seed_v1 import definition, requirement, seed_operation, step

GRAPH = definition(
    [
        step(
            "baseline",
            "Agree scope and baseline",
            "Identify the intended structural change and establish a passing behavior baseline.",
            column=0,
            requirements=[
                requirement(
                    "record",
                    (
                        "Record passing checks and the public interfaces and observable behavior "
                        "that must remain compatible."
                    ),
                    kind="validation",
                ),
                requirement(
                    "approve",
                    "Agree the refactoring scope and behavior boundaries.",
                    kind="approval",
                ),
            ],
            outputs=["Reviewed refactoring scope and passing behavior baseline"],
        ),
        step(
            "cover",
            "Confirm behavior coverage",
            (
                "Determine whether existing evidence covers the behavior that the refactor could "
                "affect."
            ),
            column=1,
            requirements=[
                requirement("assess", "Identify coverage gaps for the agreed behavior boundaries."),
                requirement(
                    "add",
                    "Add and pass characterization tests against the current implementation.",
                    kind="validation",
                    when="Important existing behavior is insufficiently covered.",
                ),
            ],
            outputs=["Behavior coverage assessment and any added baseline tests"],
        ),
        step(
            "refactor",
            "Make structural changes",
            "Improve internal structure in small, reviewable changes.",
            column=2,
            requirements=[
                requirement(
                    "pass",
                    "Run the relevant tests after each structural change and keep them passing.",
                    kind="validation",
                ),
            ],
            outputs=["Focused structural changes and passing test evidence"],
        ),
        step(
            "accept",
            "Verify compatibility and accept",
            "Review the complete refactor against the established baseline.",
            column=3,
            requirements=[
                requirement(
                    "compatibility",
                    "Verify that public interfaces and observable behavior remain compatible.",
                    kind="validation",
                ),
                requirement("approve", "Accept the behavior-preserving result.", kind="approval"),
            ],
            outputs=["Accepted refactor and compatibility evidence"],
        ),
    ],
    [
        ("baseline", "cover", "Baseline agreed"),
        ("cover", "refactor", "Coverage adequate"),
        ("refactor", "accept", "Checks stay green"),
    ],
)


class Migration(migrations.Migration):
    dependencies = [("workflows", "0009_diagnose_regression_graph")]
    operations = [seed_operation("behavior-preserving-refactor", GRAPH)]
