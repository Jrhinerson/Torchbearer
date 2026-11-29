"""Seed the authored discovery and design review workflow catalogue graph."""

from django.db import migrations

from ._graph_seed_v1 import definition, requirement, seed_operation, step

GRAPH = definition(
    [
        step(
            "frame",
            "Agree the question and timebox",
            (
                "Clarify the question to answer, the time available, and the constraints and "
                "criteria for a decision."
            ),
            column=0,
            requirements=[
                requirement(
                    "criteria",
                    (
                        "Record the question, constraints, quality requirements, and decision "
                        "criteria."
                    ),
                ),
                requirement(
                    "approve",
                    "Agree the question, timebox, and applicable design criteria.",
                    kind="approval",
                ),
            ],
            outputs=["Agreed discovery brief and decision criteria"],
        ),
        step(
            "investigate",
            "Gather and compare evidence",
            (
                "Investigate sources or run scoped experiments, then compare alternatives against "
                "the agreed criteria."
            ),
            column=1,
            requirements=[
                requirement(
                    "prototype",
                    "Use a disposable prototype to answer the open question within the timebox.",
                    when="A prototype would resolve material uncertainty.",
                ),
                requirement(
                    "evidence",
                    (
                        "Check the evidence against the question, constraints, and decision "
                        "criteria and record its limitations."
                    ),
                    kind="validation",
                ),
                requirement(
                    "architecture",
                    (
                        "Assess compatibility, operational effects, and reversibility for the "
                        "architectural alternatives."
                    ),
                    kind="validation",
                    when="The decision affects architecture or system boundaries.",
                ),
            ],
            outputs=["Evidence, alternatives, trade-offs, and unresolved risks"],
        ),
        step(
            "decide",
            "Review the proposed decision",
            "Document findings, trade-offs, and consequences, then review the proposed outcome.",
            column=2,
            requirements=[
                requirement(
                    "adr",
                    "Record the decision and its consequences in an architectural decision record.",
                    when="The investigation addresses a consequential architectural decision.",
                ),
                requirement(
                    "approve",
                    "Review the evidence and approve the decision and next steps.",
                    kind="approval",
                ),
            ],
            outputs=["Reviewed decision and applicable architectural decision record"],
        ),
        step(
            "proceed",
            "Prepare implementation slices",
            "Translate the approved decision into independently reviewable implementation slices.",
            column=3,
            row=-1,
            requirements=[
                requirement(
                    "handoff",
                    (
                        "Document the implementation breakdown, dependencies, and risks to carry "
                        "forward."
                    ),
                ),
            ],
            outputs=["Proceed decision and implementation breakdown"],
        ),
        step(
            "clarify",
            "Specify what needs clarification",
            (
                "Record the uncertainty that prevents a decision and the evidence needed "
                "to resolve it."
            ),
            column=3,
            requirements=[
                requirement(
                    "handoff",
                    "Identify the follow-up question, decision owner, and next checkpoint.",
                ),
            ],
            outputs=["Clarify decision and bounded follow-up"],
        ),
        step(
            "stop",
            "Record the stop decision",
            "Close the investigation with the reviewed rationale for stopping.",
            column=3,
            row=1,
            requirements=[
                requirement(
                    "handoff",
                    (
                        "Record why work stops and keep the findings and any conditions for "
                        "reconsideration."
                    ),
                ),
            ],
            outputs=["Stop decision and retained findings"],
        ),
    ],
    [
        ("frame", "investigate", "Brief agreed"),
        ("investigate", "decide", "Evidence ready"),
        ("decide", "proceed", "Proceed approved"),
        ("decide", "clarify", "Clarification needed"),
        ("decide", "stop", "Stop approved"),
    ],
)


class Migration(migrations.Migration):
    dependencies = [("workflows", "0018_risk_based_testing_graph")]
    operations = [seed_operation("timeboxed-discovery", GRAPH)]
