"""Seed the authored measurement and optimization workflow catalogue graph."""

from django.db import migrations

from ._graph_seed_v1 import definition, requirement, seed_operation, step

GRAPH = definition(
    [
        step(
            "target",
            "Agree the performance target",
            "Define the metric, target, representative workload, and measurement method.",
            column=0,
            requirements=[
                requirement(
                    "target",
                    (
                        "Record the target, workload, test conditions, and any correctness or "
                        "resource constraints."
                    ),
                ),
                requirement("approve", "Agree the target and measurement method.", kind="approval"),
            ],
            outputs=["Agreed performance target and measurement plan"],
        ),
        step(
            "baseline",
            "Measure the baseline",
            "Measure current performance using the agreed representative workload.",
            column=1,
            requirements=[
                requirement(
                    "measure",
                    "Record the baseline results and conditions needed to repeat the measurements.",
                    kind="validation",
                ),
            ],
            outputs=["Representative baseline and measurement conditions"],
        ),
        step(
            "profile",
            "Identify the bottleneck",
            "Profile the workload to isolate a bottleneck that affects the target.",
            column=2,
            requirements=[
                requirement(
                    "evidence",
                    "Link the proposed optimization to profiling evidence from the baseline.",
                ),
            ],
            outputs=["Bottleneck diagnosis and proposed optimization"],
        ),
        step(
            "optimize",
            "Optimize the measured cause",
            "Apply a focused optimization to the bottleneck identified by profiling.",
            column=3,
            requirements=[
                requirement(
                    "tradeoffs",
                    (
                        "Record the change and any resource or behavioral trade-offs it might "
                        "introduce."
                    ),
                ),
            ],
            outputs=["Targeted optimization and trade-off notes"],
        ),
        step(
            "accept",
            "Compare results and accept",
            "Evaluate the optimization against the baseline, target, and correctness criteria.",
            column=4,
            requirements=[
                requirement(
                    "compare",
                    (
                        "Repeat representative measurements under comparable conditions and record "
                        "the before-and-after results."
                    ),
                    kind="validation",
                ),
                requirement(
                    "correctness",
                    "Run correctness and regression checks and document observed trade-offs.",
                    kind="validation",
                ),
                requirement(
                    "approve", "Accept the measured improvement and trade-offs.", kind="approval"
                ),
            ],
            outputs=["Accepted optimization with comparable results and correctness evidence"],
        ),
    ],
    [
        ("target", "baseline", "Method agreed"),
        ("baseline", "profile", "Baseline captured"),
        ("profile", "optimize", "Cause measured"),
        ("optimize", "accept", "Ready to remeasure"),
    ],
)


class Migration(migrations.Migration):
    dependencies = [("workflows", "0013_staged_migration_graph")]
    operations = [seed_operation("measure-optimize", GRAPH)]
