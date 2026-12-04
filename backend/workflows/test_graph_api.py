from copy import deepcopy

import pytest
from django.urls import reverse

from .models import WorkflowDefinition, WorkType

pytestmark = pytest.mark.usefixtures("catalogue")


def payload():
    workflow = WorkflowDefinition.objects.get(pk="plan-execute")
    graph = deepcopy(workflow.graph)
    graph["nodes"][2]["description"] = "Validate the reviewed change and retain evidence."
    return {"graph": graph, "revision": workflow.graph_revision}


def save(client, data, key="plan-execute"):
    token = client.get(reverse("csrf-token")).json()["csrfToken"]
    return client.patch(
        reverse("workflow-graph", kwargs={"key": key}),
        data,
        format="json",
        HTTP_X_CSRFTOKEN=token,
    )


def test_save_updates_one_definition_and_compatibility_projection(client):
    assignments = list(WorkType.objects.values())
    original = WorkflowDefinition.objects.get(pk="plan-execute")
    data = payload()
    response = save(client, data)
    assert response.status_code == 200
    assert response.json()["graph"] == data["graph"]
    assert response.json()["revision"] == original.graph_revision + 1
    saved = WorkflowDefinition.objects.get(pk="plan-execute")
    assert saved.graph_updated_at > original.graph_updated_at
    assert saved.steps == original.steps  # Flat storage is only the unmapped fallback.
    assert saved.execution_profile == original.execution_profile
    assert saved.definition_version == original.definition_version
    summary = client.get(reverse("workflow-list")).json()[0]
    assert summary["steps"][2] == data["graph"]["nodes"][2]["description"]
    assert list(WorkType.objects.values()) == assignments


def test_stale_and_duplicate_saves_cannot_overwrite_the_current_graph(client):
    data = payload()
    assert save(client, data).status_code == 200
    data["graph"]["nodes"][0]["title"] = "Stale overwrite"
    assert save(client, data).status_code == 409
    current = client.get(reverse("workflow-graph", kwargs={"key": "plan-execute"})).json()
    assert current["revision"] == data["revision"] + 1
    assert current["graph"]["nodes"][0]["title"] == "Define scope"


def test_workflow_skill_changes_are_independent_and_preserved_by_graph_only_saves(client):
    plan_data = payload()
    spec = WorkflowDefinition.objects.get(pk="spec-driven")
    response = save(client, {**plan_data, "skill_ids": ["tdd", "research"]})
    assert response.status_code == 200
    assert response.json()["skill_ids"] == ["research", "tdd"]
    assert save(client, {**plan_data, "skill_ids": []}).status_code == 409
    assert save(client, payload()).json()["skill_ids"] == ["research", "tdd"]

    response = save(
        client,
        {"graph": spec.graph, "revision": spec.graph_revision, "skill_ids": ["tdd"]},
        key=spec.pk,
    )
    assert response.status_code == 200
    assert save(client, {**payload(), "skill_ids": []}).json()["skill_ids"] == []
    assert client.get(reverse("workflow-graph", kwargs={"key": spec.pk})).json()["skill_ids"] == [
        "tdd"
    ]


@pytest.mark.parametrize("skill_ids", [["unknown"], ["tdd", "tdd"], [True], "tdd", None])
def test_invalid_skill_selections_do_not_change_the_workflow(client, skill_ids):
    before = WorkflowDefinition.objects.values().get(pk="plan-execute")
    response = save(client, {**payload(), "skill_ids": skill_ids})
    assert response.status_code == 400 and response.json()["errors"]["skill_ids"]
    assert WorkflowDefinition.objects.values().get(pk="plan-execute") == before


def test_skills_round_trip_as_part_of_individual_steps(client):
    data = payload()
    scope, implement, validate, *_ = data["graph"]["nodes"]
    scope["skill_ids"] = ["research"]
    del implement["skill_ids"]
    validate["skill_ids"] = ["research", "tdd"]

    response = save(client, data)
    assert response.status_code == 200
    url = reverse("workflow-graph", kwargs={"key": "plan-execute"})
    saved = client.get(url).json()
    assert saved["graph"]["nodes"] == data["graph"]["nodes"]
    assert "skill_ids" not in implement
    assert saved["skill_ids"] == ["handoff"]

    del validate["skill_ids"]
    assert save(client, data).status_code == 409
    response = save(client, {**data, "revision": saved["revision"]})
    assert response.status_code == 200
    assert response.json()["graph"]["nodes"][0]["skill_ids"] == ["research"]
    assert "skill_ids" not in response.json()["graph"]["nodes"][2]


@pytest.mark.parametrize(
    ("skill_ids", "path"),
    [
        (["unknown"], "nodes.0.skill_ids.0"),
        (["tdd", "tdd"], "nodes.0.skill_ids.1"),
        ([{}], "nodes.0.skill_ids.0"),
        (None, "nodes.0.skill_ids"),
        ("tdd", "nodes.0.skill_ids"),
    ],
)
def test_invalid_step_skills_do_not_change_the_graph(client, skill_ids, path):
    before = WorkflowDefinition.objects.values().get(pk="plan-execute")
    data = payload()
    data["graph"]["nodes"][0]["skill_ids"] = skill_ids
    response = save(client, data)
    assert response.status_code == 400 and path in response.json()["errors"]["graph"]
    assert WorkflowDefinition.objects.values().get(pk="plan-execute") == before


@pytest.mark.parametrize("problem", ["cycle", "disconnected", "blank", "unknown-field"])
def test_invalid_graph_saves_return_paths_and_leave_all_data_unchanged(client, problem):
    before = list(WorkflowDefinition.objects.values())
    data = payload()
    graph = data["graph"]
    if problem == "cycle":
        graph["edges"].append(
            {"id": "back", "source": "accept", "target": "scope", "condition": "Repeat"}
        )
    elif problem == "disconnected":
        graph["edges"].pop()
    elif problem == "blank":
        graph["nodes"][0]["requirements"][0]["description"] = ""
    else:
        graph["nodes"][0]["script"] = "not executable"
    response = save(client, data)
    assert response.status_code == 400 and response.json()["errors"]["graph"]
    assert list(WorkflowDefinition.objects.values()) == before


@pytest.mark.parametrize(
    "data",
    [
        None,
        [],
        {},
        {"graph": None, "revision": 1},
        {"revision": 1},
        {"graph": {}, "revision": -1},
        {"graph": {}, "revision": True},
        {"graph": {}, "revision": "1"},
        {"graph": {}, "revision": 1, "name": "Overwrite"},
    ],
)
def test_invalid_update_contract_is_rejected(client, data):
    before = list(WorkflowDefinition.objects.values())
    assert save(client, data).status_code == 400
    assert list(WorkflowDefinition.objects.values()) == before


def test_only_authored_graphs_can_be_saved(client):
    assert save(client, payload(), key="missing").status_code == 404
    WorkflowDefinition.objects.filter(pk="spec-driven").update(
        graph=None, graph_revision=0, graph_updated_at=None
    )
    assert save(client, payload(), key="spec-driven").status_code == 409
    assert WorkflowDefinition.objects.get(pk="spec-driven").graph is None


@pytest.mark.parametrize("verification", ["missing", "wrong-token", "untrusted-origin"])
def test_graph_saves_require_csrf(client, verification):
    data = payload()
    token = client.get(reverse("csrf-token")).json()["csrfToken"]
    headers = {"HTTP_X_CSRFTOKEN": "wrong" if verification == "wrong-token" else token}
    if verification == "missing":
        headers = {}
    if verification == "untrusted-origin":
        headers["HTTP_ORIGIN"] = "https://untrusted.example"
    response = client.patch(
        reverse("workflow-graph", kwargs={"key": "plan-execute"}),
        data,
        format="json",
        **headers,
    )
    assert response.status_code == 403
    assert WorkflowDefinition.objects.get(pk="plan-execute").graph_revision == data["revision"]
