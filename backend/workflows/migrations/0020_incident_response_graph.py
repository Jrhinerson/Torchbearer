"""Seed the authored incident response workflow catalogue graph."""

from django.db import migrations

from ._graph_seed_v1 import definition, requirement, seed_operation, step

GRAPH = definition(
    [
        step(
            "assess",
            "Assess impact and coordinate",
            (
                "Determine the current impact, establish response ownership, and start "
                "the incident timeline."
            ),
            column=0,
            requirements=[
                requirement(
                    "impact",
                    (
                        "Record affected services, symptoms, severity, response roles, and "
                        "communication channels."
                    ),
                ),
            ],
            outputs=["Incident impact assessment, response ownership, and timeline"],
        ),
        step(
            "contain",
            "Contain impact and stabilize",
            "Apply proportionate mitigation to reduce impact and restore stability.",
            column=1,
            requirements=[
                requirement(
                    "approve",
                    "Authorize operational mitigation before applying it.",
                    kind="approval",
                    when="The response procedure requires explicit mitigation authorization.",
                ),
                requirement(
                    "record",
                    (
                        "Record mitigation actions and outcomes and share the current status with "
                        "affected stakeholders."
                    ),
                ),
            ],
            outputs=["Mitigation evidence and stakeholder status update"],
        ),
        step(
            "recover",
            "Verify and accept recovery",
            "Confirm affected services have recovered and are stable under observation.",
            column=2,
            requirements=[
                requirement(
                    "stability",
                    (
                        "Verify service recovery and monitor stability against the agreed health "
                        "indicators."
                    ),
                    kind="validation",
                ),
                requirement(
                    "approve",
                    "Accept recovery based on the observed stability evidence.",
                    kind="approval",
                ),
                requirement("notify", "Communicate recovery status and any remaining impact."),
            ],
            outputs=["Accepted service recovery and stability evidence"],
        ),
        step(
            "correct",
            "Diagnose and correct the cause",
            "Investigate contributing causes and implement a durable correction.",
            column=3,
            requirements=[
                requirement(
                    "cause",
                    "Record the evidence for the cause and link it to the durable correction.",
                ),
                requirement(
                    "reproduce",
                    "Reproduce the original failure and show the durable correction addresses it.",
                    kind="validation",
                    when="The original failure can be reproduced safely and practically.",
                ),
                requirement(
                    "verify",
                    "Verify the correction with appropriate behavior and stability checks.",
                    kind="validation",
                ),
            ],
            outputs=["Cause assessment, verified durable correction, and supporting evidence"],
        ),
        step(
            "follow-up",
            "Review prevention work",
            (
                "Review the response timeline, causes, durable correction, and outstanding "
                "prevention work."
            ),
            column=4,
            requirements=[
                requirement(
                    "actions", "Record prevention actions, owners, and review checkpoints."
                ),
                requirement(
                    "approve",
                    "Review the prevention work and accept the incident follow-up.",
                    kind="approval",
                ),
            ],
            outputs=["Reviewed incident record and owned prevention actions"],
        ),
    ],
    [
        ("assess", "contain", "Response coordinated"),
        ("contain", "recover", "Impact contained"),
        ("recover", "correct", "Recovery accepted"),
        ("correct", "follow-up", "Correction verified"),
    ],
)


class Migration(migrations.Migration):
    dependencies = [("workflows", "0019_timeboxed_discovery_graph")]
    operations = [seed_operation("incident-response", GRAPH)]
