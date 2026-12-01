"""Seed the authored spec-driven workflow catalogue graph."""

from django.db import migrations

from ._graph_seed_v1 import definition, requirement, seed_operation, step

GRAPH = definition(
    [
        step(
            "specify",
            "Specify behavior",
            "Write the intended behavior, acceptance criteria, and edge cases.",
            column=0,
            requirements=[
                requirement(
                    "criteria", "Record verifiable examples, edge cases, and scope boundaries."
                ),
                requirement(
                    "interfaces",
                    (
                        "Document requests, responses, errors, authentication, and compatibility "
                        "expectations."
                    ),
                    when="The change affects an interface or integration.",
                ),
            ],
            outputs=["Draft specification and applicable interface contracts"],
        ),
        step(
            "plan",
            "Agree the plan",
            "Close open questions and plan independently verifiable implementation slices.",
            column=1,
            requirements=[
                requirement(
                    "slices",
                    (
                        "Give each slice a verification target and resolve questions that would "
                        "block implementation."
                    ),
                ),
                requirement(
                    "contract-tests",
                    "Define contract tests for compatibility, authentication, and failure paths.",
                    when="The change affects an interface or integration.",
                ),
                requirement(
                    "approve",
                    "Approve the specification, applicable contracts, and implementation plan.",
                    kind="approval",
                ),
            ],
            outputs=["Approved specification and technical plan"],
        ),
        step(
            "implement",
            "Implement and verify slices",
            "Implement the agreed slices and gather acceptance evidence as each is completed.",
            column=2,
            requirements=[
                requirement(
                    "criteria",
                    (
                        "Verify acceptance criteria and edge cases and run the agreed regression "
                        "checks."
                    ),
                    kind="validation",
                ),
                requirement(
                    "contracts",
                    (
                        "Run contract, authentication, compatibility, and failure-path checks in a "
                        "representative environment."
                    ),
                    kind="validation",
                    when="The change affects an interface or integration.",
                ),
            ],
            outputs=[
                "Implementation and acceptance evidence, including applicable contract results"
            ],
        ),
        step(
            "accept",
            "Review against the specification",
            (
                "Review the implemented behavior and compatibility evidence against the approved "
                "specification."
            ),
            column=3,
            requirements=[
                requirement(
                    "approve",
                    (
                        "Accept the implementation against the specification and applicable "
                        "compatibility evidence."
                    ),
                    kind="approval",
                ),
            ],
            outputs=["Accepted implementation and review decision"],
        ),
    ],
    [
        ("specify", "plan", "Draft ready"),
        ("plan", "implement", "Plan approved"),
        ("implement", "accept", "Slices verified"),
    ],
)


class Migration(migrations.Migration):
    dependencies = [("workflows", "0006_merge_graph_and_profiles")]
    operations = [seed_operation("spec-driven", GRAPH)]
