"""Seed the authored design and validation workflow catalogue graph."""

from django.db import migrations

from ._graph_seed_v1 import definition, requirement, seed_operation, step

GRAPH = definition(
    [
        step(
            "journey",
            "Define the user journey",
            "Identify who uses the experience, what they need to do, and how they know it worked.",
            column=0,
            requirements=[
                requirement(
                    "states",
                    "Document the main journey, important alternate states, and success criteria.",
                ),
            ],
            outputs=["User journey and interaction success criteria"],
        ),
        step(
            "design",
            "Review the interaction design",
            "Resolve interaction and visual design questions before implementation.",
            column=1,
            requirements=[
                requirement(
                    "prototype",
                    "Use a mockup or prototype to evaluate the unresolved interaction or layout.",
                    when="An interaction or visual decision needs exploration.",
                ),
                requirement(
                    "approve", "Approve the reviewed user journey and design.", kind="approval"
                ),
            ],
            outputs=["Approved design with applicable mockup or prototype"],
        ),
        step(
            "implement",
            "Implement the design",
            "Build the agreed experience and its relevant interaction states.",
            column=2,
            requirements=[
                requirement(
                    "states",
                    "Implement the agreed behavior and make the experience available for review.",
                ),
            ],
            outputs=["Implemented interaction and review build"],
        ),
        step(
            "accept",
            "Validate the experience",
            "Evaluate the implementation against the approved journey and design.",
            column=3,
            requirements=[
                requirement(
                    "visual",
                    "Check interactions, responsive layouts, and visual results.",
                    kind="validation",
                ),
                requirement(
                    "keyboard",
                    "Verify keyboard access and run the relevant automated behavior tests.",
                    kind="validation",
                ),
                requirement(
                    "approve",
                    "Accept the implemented experience and review evidence.",
                    kind="approval",
                ),
            ],
            outputs=["Accepted experience and interaction, visual, and accessibility evidence"],
        ),
    ],
    [
        ("journey", "design", "Journey defined"),
        ("design", "implement", "Design approved"),
        ("implement", "accept", "Ready for review"),
    ],
)


class Migration(migrations.Migration):
    dependencies = [("workflows", "0010_behavior_preserving_refactor_graph")]
    operations = [seed_operation("design-validate", GRAPH)]
