"""Seed the authored security-focused workflow catalogue graph."""

from django.db import migrations

from ._graph_seed_v1 import definition, requirement, seed_operation, step

GRAPH = definition(
    [
        step(
            "assess",
            "Assess the security exposure",
            "Review the reported vulnerability or model threats to the affected system.",
            column=0,
            requirements=[
                requirement(
                    "exposure",
                    (
                        "Document affected assets, trust boundaries, impact, and existing "
                        "safeguards without including credentials or secrets."
                    ),
                ),
            ],
            outputs=["Threat or vulnerability assessment"],
        ),
        step(
            "plan",
            "Agree mitigation scope",
            "Translate the assessment into security requirements and plan the defenses.",
            column=1,
            requirements=[
                requirement(
                    "criteria",
                    (
                        "State which security properties the defenses must preserve and how those "
                        "properties will be checked."
                    ),
                ),
                requirement(
                    "approve",
                    "Approve the mitigation scope and verification criteria.",
                    kind="approval",
                ),
            ],
            outputs=["Approved mitigation plan and security requirements"],
        ),
        step(
            "defend",
            "Implement and verify defenses",
            "Implement the agreed safeguards and verify that they address the assessed risks.",
            column=2,
            requirements=[
                requirement(
                    "checks",
                    (
                        "Verify relevant misuse cases, expected control behavior, and legitimate "
                        "behavior with defensive regression checks."
                    ),
                    kind="validation",
                ),
                requirement(
                    "evidence",
                    (
                        "Run appropriate security checks and keep credentials and secrets out of "
                        "verification evidence."
                    ),
                    kind="validation",
                ),
            ],
            outputs=["Mitigations and security verification evidence"],
        ),
        step(
            "accept",
            "Review remaining risk",
            (
                "Review the defenses and document remaining risks, their impact, and follow-up "
                "ownership."
            ),
            column=3,
            requirements=[
                requirement(
                    "approve",
                    "Accept the security review and documented remaining risk.",
                    kind="approval",
                ),
            ],
            outputs=["Reviewed defenses and remaining-risk decision"],
        ),
    ],
    [
        ("assess", "plan", "Exposure assessed"),
        ("plan", "defend", "Scope approved"),
        ("defend", "accept", "Defenses verified"),
    ],
)


class Migration(migrations.Migration):
    dependencies = [("workflows", "0014_measure_optimize_graph")]
    operations = [seed_operation("security-focused", GRAPH)]
