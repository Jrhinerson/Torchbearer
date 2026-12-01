"""Seed the authored staged migration workflow catalogue graph."""

from django.db import migrations

from ._graph_seed_v1 import definition, requirement, seed_operation, step

GRAPH = definition(
    [
        step(
            "assess",
            "Assess data and compatibility",
            (
                "Identify existing data, affected consumers, and compatibility and integrity "
                "constraints."
            ),
            column=0,
            requirements=[
                requirement(
                    "constraints",
                    (
                        "Record data invariants, supported versions, and whether old and new "
                        "structures must coexist."
                    ),
                ),
            ],
            outputs=["Data and compatibility assessment"],
        ),
        step(
            "rehearse",
            "Plan and rehearse migration",
            "Prepare the migration sequence, integrity checks, and recovery strategy.",
            column=1,
            requirements=[
                requirement(
                    "rehearse",
                    (
                        "Rehearse the migration and recovery on representative existing data and "
                        "check integrity and compatibility."
                    ),
                    kind="validation",
                ),
                requirement(
                    "approve",
                    "Approve the migration and recovery plan and criteria for switching consumers.",
                    kind="approval",
                ),
            ],
            outputs=["Approved migration and recovery plan with rehearsal evidence"],
        ),
        step(
            "expand",
            "Expand and backfill",
            "Prepare the new structures and migrate existing data while both versions coexist.",
            column=2,
            row=-1,
            requirements=[
                requirement(
                    "compatibility",
                    (
                        "Verify that old and new versions can coexist and that backfilled data "
                        "satisfies the integrity checks."
                    ),
                    kind="validation",
                ),
            ],
            outputs=["Expanded structures and verified backfill"],
        ),
        step(
            "switch",
            "Switch consumers and verify",
            "Switch consumers to the new structure using the path approved in rehearsal.",
            column=3,
            requirements=[
                requirement(
                    "switch",
                    "Apply the rehearsed direct migration at switchover.",
                    when="Coexistence was unnecessary and the expansion step was bypassed.",
                ),
                requirement(
                    "verify",
                    (
                        "Verify data integrity, application compatibility, and continued recovery "
                        "readiness after the switch."
                    ),
                    kind="validation",
                ),
            ],
            outputs=["Switchover, integrity, and compatibility evidence"],
        ),
        step(
            "retire",
            "Review and retire old structures",
            "Review the verified switchover and decide whether legacy structures can be retired.",
            column=4,
            requirements=[
                requirement(
                    "approve",
                    (
                        "Approve destructive retirement after confirming consumers have switched "
                        "and recovery is available."
                    ),
                    kind="approval",
                    when="Legacy structures remain and are ready for destructive retirement.",
                ),
                requirement(
                    "record",
                    (
                        "Record the retirement result or document any deferred cleanup and its "
                        "conditions."
                    ),
                ),
            ],
            outputs=["Reviewed migration evidence and retirement or deferral record"],
        ),
    ],
    [
        ("assess", "rehearse", "Constraints known"),
        ("rehearse", "expand", "Coexistence needed"),
        ("rehearse", "switch", "Direct switch approved"),
        ("expand", "switch", "Backfill verified"),
        ("switch", "retire", "Integrity verified"),
    ],
)


class Migration(migrations.Migration):
    dependencies = [("workflows", "0012_accessibility_remediation_graph")]
    operations = [seed_operation("staged-migration", GRAPH)]
