"""Seed the authored accessibility remediation workflow catalogue graph."""

from django.db import migrations

from ._graph_seed_v1 import definition, requirement, seed_operation, step

GRAPH = definition(
    [
        step(
            "assess",
            "Assess accessibility barriers",
            (
                "Identify applicable accessibility standards and reproduce barriers in affected "
                "journeys."
            ),
            column=0,
            requirements=[
                requirement(
                    "barriers",
                    (
                        "Record affected interactions, the relevant criteria, and evidence of the "
                        "barriers."
                    ),
                ),
                requirement(
                    "approve",
                    (
                        "Agree the accessibility requirements, evaluation scope, and acceptance "
                        "criteria."
                    ),
                    kind="approval",
                ),
            ],
            outputs=["Barrier assessment and agreed acceptance criteria"],
        ),
        step(
            "remediate",
            "Remediate the barriers",
            "Implement targeted changes that resolve the identified barriers.",
            column=1,
            requirements=[
                requirement(
                    "scope", "Tie each fix to a reported barrier and preserve related interactions."
                ),
            ],
            outputs=["Targeted accessibility fixes"],
        ),
        step(
            "evaluate",
            "Evaluate the affected journeys",
            "Verify the fixes with automated checks and human evaluation.",
            column=2,
            requirements=[
                requirement(
                    "automated",
                    "Run the applicable automated accessibility checks and record their results.",
                    kind="validation",
                ),
                requirement(
                    "keyboard",
                    "Evaluate affected interactions with a keyboard and check the full journey.",
                    kind="validation",
                    when="The journey includes keyboard-operable interactions.",
                ),
                requirement(
                    "human",
                    (
                        "Evaluate the barriers using relevant assistive technology and other human "
                        "checks."
                    ),
                    kind="validation",
                ),
            ],
            outputs=["Automated and human accessibility evaluation evidence"],
        ),
        step(
            "accept",
            "Review remaining barriers",
            "Review evaluation evidence and document unresolved barriers and their impact.",
            column=3,
            requirements=[
                requirement(
                    "remaining", "Record any remaining barriers and the next actions they require."
                ),
                requirement(
                    "approve",
                    "Accept the evaluated improvements and agree any follow-up.",
                    kind="approval",
                ),
            ],
            outputs=["Accepted remediation and documented remaining barriers"],
        ),
    ],
    [
        ("assess", "remediate", "Scope agreed"),
        ("remediate", "evaluate", "Fixes ready"),
        ("evaluate", "accept", "Evidence recorded"),
    ],
)


class Migration(migrations.Migration):
    dependencies = [("workflows", "0011_design_validate_graph")]
    operations = [seed_operation("accessibility-remediation", GRAPH)]
