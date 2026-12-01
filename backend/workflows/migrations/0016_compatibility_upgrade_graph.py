"""Seed the authored compatibility upgrade workflow catalogue graph."""

from django.db import migrations

from ._graph_seed_v1 import definition, requirement, seed_operation, step

GRAPH = definition(
    [
        step(
            "assess",
            "Assess breaking changes",
            (
                "Review the upgrade's breaking changes and the compatibility of consumers and "
                "environments."
            ),
            column=0,
            requirements=[
                requirement(
                    "matrix",
                    (
                        "Identify supported environments and integrations, impacted versions, and "
                        "needed adaptations."
                    ),
                ),
            ],
            outputs=["Compatibility assessment and proposed upgrade plan"],
        ),
        step(
            "baseline",
            "Agree a passing baseline",
            "Verify the current state and agree a manageable upgrade sequence.",
            column=1,
            requirements=[
                requirement(
                    "pass",
                    "Record current build, regression, and relevant integration results.",
                    kind="validation",
                ),
                requirement(
                    "approve",
                    "Approve the upgrade approach and compatibility expectations.",
                    kind="approval",
                ),
            ],
            outputs=["Approved upgrade approach and passing baseline"],
        ),
        step(
            "upgrade",
            "Upgrade and adapt",
            (
                "Upgrade dependencies or runtimes in manageable steps and adapt affected code and "
                "configuration."
            ),
            column=2,
            requirements=[
                requirement(
                    "record",
                    (
                        "Record applied versions and required adaptations and verify affected "
                        "behavior after each step."
                    ),
                    kind="validation",
                ),
            ],
            outputs=["Updated dependencies or runtime and reviewed adaptations"],
        ),
        step(
            "accept",
            "Verify compatibility and accept",
            "Compare the upgraded state with the baseline across the agreed support boundaries.",
            column=3,
            requirements=[
                requirement(
                    "compatibility",
                    "Verify affected integrations and supported environments.",
                    kind="validation",
                ),
                requirement(
                    "checks",
                    "Run regression and build checks and document any compatibility limits.",
                    kind="validation",
                ),
                requirement(
                    "approve", "Accept the upgrade and compatibility evidence.", kind="approval"
                ),
            ],
            outputs=["Accepted upgrade and compatibility verification evidence"],
        ),
    ],
    [
        ("assess", "baseline", "Impact understood"),
        ("baseline", "upgrade", "Approach approved"),
        ("upgrade", "accept", "Upgrade ready"),
    ],
)


class Migration(migrations.Migration):
    dependencies = [("workflows", "0015_security_focused_graph")]
    operations = [seed_operation("compatibility-upgrade", GRAPH)]
