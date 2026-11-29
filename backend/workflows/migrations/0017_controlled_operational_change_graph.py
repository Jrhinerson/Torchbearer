"""Seed the authored controlled operational change workflow catalogue graph."""

from django.db import migrations

from ._graph_seed_v1 import definition, requirement, seed_operation, step

GRAPH = definition(
    [
        step(
            "assess",
            "Assess impact and success criteria",
            "Identify affected environments, dependencies, users, and measures of success.",
            column=0,
            requirements=[
                requirement(
                    "criteria",
                    (
                        "Define health indicators, success thresholds, stop criteria, and the "
                        "expected impact."
                    ),
                ),
            ],
            outputs=["Impact assessment and rollout decision criteria"],
        ),
        step(
            "plan",
            "Plan and authorize the change",
            (
                "Plan rollout, observation, and recovery, then rehearse in a representative "
                "environment."
            ),
            column=1,
            requirements=[
                requirement(
                    "plan",
                    (
                        "Record rollout stages, recovery triggers, decision owners, and "
                        "communication responsibilities."
                    ),
                ),
                requirement(
                    "rehearse",
                    (
                        "Validate the configuration and rehearse the recovery procedure in a "
                        "representative environment."
                    ),
                    kind="validation",
                ),
                requirement(
                    "approve",
                    "Authorize the operational change and its rollout and recovery plan.",
                    kind="approval",
                ),
            ],
            outputs=["Authorized rollout and recovery plan with environment validation"],
        ),
        step(
            "observe",
            "Roll out and observe health",
            "Apply the authorized change and monitor health against the agreed criteria.",
            column=2,
            requirements=[
                requirement(
                    "gradual",
                    "Roll out in controlled increments with observation windows.",
                    when="The change can be staged or released to a subset of the environment.",
                ),
                requirement(
                    "signals",
                    (
                        "Record monitored health and success indicators and evaluate the agreed "
                        "stop criteria."
                    ),
                    kind="validation",
                ),
                requirement(
                    "continue",
                    "Approve rollout continuation based on observed health at the planned gates.",
                    kind="approval",
                    when="A staged rollout is healthy and has more increments.",
                ),
            ],
            outputs=["Rollout observations and continue-or-recover decision evidence"],
            iteration_note=(
                "For a staged rollout, repeat observation and approval at each planned gate before "
                "expanding further."
            ),
        ),
        step(
            "accept",
            "Accept the rollout",
            "Confirm the completed rollout meets the agreed criteria and is ready for handoff.",
            column=3,
            row=-1,
            requirements=[
                requirement(
                    "stable",
                    "Verify post-rollout health after the agreed observation window.",
                    kind="validation",
                ),
                requirement(
                    "approve",
                    "Accept the operational result and its rollout evidence.",
                    kind="approval",
                ),
            ],
            outputs=["Accepted operational change and monitoring record"],
        ),
        step(
            "recover",
            "Recover and verify stability",
            "Stop the rollout and carry out the authorized recovery plan.",
            column=3,
            row=1,
            requirements=[
                requirement(
                    "stable",
                    "Verify recovery against the agreed health criteria.",
                    kind="validation",
                ),
                requirement(
                    "handoff",
                    "Record the recovery outcome, communicate status, and assign any follow-up.",
                ),
            ],
            outputs=["Verified recovery, status record, and follow-up actions"],
        ),
    ],
    [
        ("assess", "plan", "Criteria agreed"),
        ("plan", "observe", "Rollout authorized"),
        ("observe", "accept", "Rollout healthy and complete"),
        ("observe", "recover", "Recovery criteria met"),
    ],
)


class Migration(migrations.Migration):
    dependencies = [("workflows", "0016_compatibility_upgrade_graph")]
    operations = [seed_operation("controlled-operational-change", GRAPH)]
