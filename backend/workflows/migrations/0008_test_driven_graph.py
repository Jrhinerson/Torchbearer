"""Seed the authored test-driven workflow catalogue graph."""

from django.db import migrations

from ._graph_seed_v1 import definition, requirement, seed_operation, step

GRAPH = definition(
    [
        step(
            "agree",
            "Agree behavior examples",
            (
                "Agree concrete behavior examples and decide which public boundary will exercise "
                "the behavior."
            ),
            column=0,
            requirements=[
                requirement("examples", "Record expected outcomes and important edge cases."),
                requirement("approve", "Agree the behavior and test boundaries.", kind="approval"),
            ],
            outputs=["Agreed behavior examples and test boundaries"],
        ),
        step(
            "red",
            "Demonstrate a failing test",
            "Write and run one focused test for the next behavior example.",
            column=1,
            requirements=[
                requirement(
                    "failure",
                    (
                        "Confirm the test fails for the intended behavioral reason before changing "
                        "the implementation."
                    ),
                    kind="validation",
                ),
            ],
            outputs=["Focused failing test and observed failure"],
        ),
        step(
            "green",
            "Make the test pass",
            "Implement the smallest behavior change that satisfies the selected example.",
            column=2,
            requirements=[
                requirement(
                    "pass",
                    "Run the new test and confirm the updated behavior passes.",
                    kind="validation",
                ),
            ],
            outputs=["Passing test and behavior change"],
        ),
        step(
            "refactor",
            "Refactor with tests passing",
            "Improve the structure of the implementation and tests while preserving the behavior.",
            column=3,
            requirements=[
                requirement(
                    "pass",
                    "Keep the focused tests passing through each refactoring change.",
                    kind="validation",
                ),
            ],
            outputs=["Refined implementation and meaningful automated tests"],
            iteration_note=(
                "For each remaining example, repeat the failing-test, passing-implementation, and "
                "refactoring cycle before final review."
            ),
        ),
        step(
            "accept",
            "Review and accept",
            "Review the completed examples and the implemented behavior.",
            column=4,
            requirements=[
                requirement(
                    "suite", "Run final affected and regression checks.", kind="validation"
                ),
                requirement(
                    "approve", "Accept the reviewed behavior and test evidence.", kind="approval"
                ),
            ],
            outputs=["Accepted implementation and final test evidence"],
        ),
    ],
    [
        ("agree", "red", "Examples agreed"),
        ("red", "green", "Failure confirmed"),
        ("green", "refactor", "Test passes"),
        ("refactor", "accept", "Examples covered"),
    ],
)


class Migration(migrations.Migration):
    dependencies = [("workflows", "0007_spec_driven_graph")]
    operations = [seed_operation("test-driven", GRAPH)]
