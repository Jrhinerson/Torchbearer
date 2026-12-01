"""Seed the authored diagnosis and regression workflow catalogue graph."""

from django.db import migrations

from ._graph_seed_v1 import definition, requirement, seed_operation, step

GRAPH = definition(
    [
        step(
            "reproduce",
            "Reproduce the failure",
            "Reduce the reported symptom to a reproducible case.",
            column=0,
            requirements=[
                requirement(
                    "case",
                    (
                        "Record the smallest reliable reproduction, its environment, and expected "
                        "and observed behavior."
                    ),
                ),
            ],
            outputs=["Reproduction and expected outcome"],
        ),
        step(
            "diagnose",
            "Review diagnosis and scope",
            "Investigate competing explanations and identify a scoped correction.",
            column=1,
            requirements=[
                requirement(
                    "cause",
                    (
                        "Correlate the proposed cause with the reproduction and record the "
                        "evidence that rules out competing explanations."
                    ),
                ),
                requirement(
                    "approve", "Review the diagnosis and agree the fix scope.", kind="approval"
                ),
            ],
            outputs=["Cause assessment and reviewed fix scope"],
        ),
        step(
            "regression",
            "Capture regression failure",
            "Write a regression test that captures the original failure.",
            column=2,
            requirements=[
                requirement(
                    "failure",
                    (
                        "Run the regression test against the original behavior and confirm it "
                        "detects the reported failure."
                    ),
                    kind="validation",
                ),
            ],
            outputs=["Regression test and failing result"],
        ),
        step(
            "fix",
            "Implement the scoped fix",
            "Correct the diagnosed cause within the reviewed scope.",
            column=3,
            requirements=[
                requirement(
                    "pass",
                    "Show the failing regression test passes with the correction.",
                    kind="validation",
                ),
            ],
            outputs=["Scoped fix and passing regression result"],
        ),
        step(
            "accept",
            "Verify and accept the fix",
            "Verify the correction against the original report and related behavior.",
            column=4,
            requirements=[
                requirement(
                    "verify",
                    (
                        "Rerun the original reproduction and affected behavior checks and record "
                        "the results."
                    ),
                    kind="validation",
                ),
                requirement(
                    "approve", "Accept the verified fix and regression evidence.", kind="approval"
                ),
            ],
            outputs=["Accepted fix, regression test, and verification evidence"],
        ),
    ],
    [
        ("reproduce", "diagnose", "Case reproduced"),
        ("diagnose", "regression", "Scope reviewed"),
        ("regression", "fix", "Failure captured"),
        ("fix", "accept", "Regression passes"),
    ],
)


class Migration(migrations.Migration):
    dependencies = [("workflows", "0008_test_driven_graph")]
    operations = [seed_operation("diagnose-regression", GRAPH)]
