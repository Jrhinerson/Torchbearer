import io
import json
from email.message import Message

import pytest
from django.urls import reverse

from .api import GitHubClient
from .github_projects import ISSUES_QUERY, PROJECTS_QUERY
from .test_api import client as client
from .test_api import service as service
from .test_api import write

pytestmark = pytest.mark.django_db


def project_page(nodes, next_cursor=None):
    return {
        "nodes": nodes,
        "pageInfo": {"hasNextPage": next_cursor is not None, "endCursor": next_cursor},
    }


def project_item(repository, title, *, state="OPEN"):
    return {
        "content": {
            "__typename": "Issue",
            "number": 42,
            "title": title,
            "body": "Details",
            "repository": {"nameWithOwner": repository},
            "state": state,
        }
    }


def test_board_browse_lists_personal_and_organization_owners(client, service, monkeypatch):
    service.connect("chosen")
    calls = []

    def api_page(path, token, **params):
        assert (path, token) == ("user/orgs", "fixture_chosen")
        assert params["per_page"] == 100
        if params["page"] == 1:
            return [{"login": "team"}], True
        assert params["page"] == 2
        return [{"login": "TEAM"}, {"login": "second-team"}], False

    def graphql(token, query, **variables):
        assert (token, query) == ("fixture_chosen", PROJECTS_QUERY)
        calls.append(variables)
        board = {"id": "PVT_board", "title": "Roadmap", "number": 7}
        return {"data": {"repositoryOwner": {"projectsV2": project_page([board], "page-2")}}}

    monkeypatch.setattr(service.client, "api_page", api_page, raising=False)
    monkeypatch.setattr(service.client, "graphql", graphql, raising=False)
    assert write(client, "post", "github-project-owners").json() == {
        "owners": ["chosen", "team", "second-team"]
    }
    first = write(client, "post", "github-projects", {"owner": "team"}).json()
    assert first["items"] == [{"id": "PVT_board", "title": "Roadmap", "number": 7}]
    assert first["next"] != "page-2"
    assert (
        write(
            client, "post", "github-projects", {"owner": "chosen", "cursor": first["next"]}
        ).status_code
        == 400
    )
    assert (
        write(
            client, "post", "github-projects", {"owner": "team", "cursor": first["next"]}
        ).status_code
        == 200
    )
    assert calls == [{"owner": "team", "after": None}, {"owner": "team", "after": "page-2"}]


def test_board_filters_across_pages_and_preserves_cross_repository_issue_identity(
    client, service, monkeypatch
):
    service.connect("chosen")
    calls = []

    def graphql(token, query, **variables):
        assert (token, query) == ("fixture_chosen", ISSUES_QUERY)
        calls.append(variables)
        first = project_item("team/platform", "Timeout")
        second = project_item("team/tools", "Docs")
        excluded = [{"content": None}, {"content": {"__typename": "PullRequest"}}]
        rows = [first, second, *excluded]
        if variables["filter"] == "is:issue is:closed repo:team/tools":
            rows = (
                []
                if variables["after"] is None
                else [project_item("team/tools", "Closed", state="CLOSED")]
            )
        next_cursor = None if variables["after"] else "page-2"
        return {"data": {"node": {"items": project_page(rows, next_cursor)}}}

    monkeypatch.setattr(service.client, "graphql", graphql, raising=False)
    source = {"project": "PVT_board"}
    board_page = write(client, "post", "github-project-issues", source).json()
    assert [(item["repository"], item["number"]) for item in board_page["items"]] == [
        ("team/platform", 42),
        ("team/tools", 42),
    ]
    filters = {**source, "repository": "team/tools", "state": "closed"}
    assert (
        write(
            client,
            "post",
            "github-project-issues",
            {
                **filters,
                "cursor": board_page["next"],
            },
        ).status_code
        == 400
    )
    filtered = write(client, "post", "github-project-issues", filters).json()
    assert filtered["items"] == []
    result = write(client, "post", "github-project-issues", {**filters, "cursor": filtered["next"]})
    assert result.json() == {
        "items": [{"repository": "team/tools", "number": 42, "title": "Closed", "body": "Details"}],
        "next": None,
    }
    assert calls == [
        {"id": "PVT_board", "after": None, "filter": "is:issue is:open"},
        {"id": "PVT_board", "after": None, "filter": "is:issue is:closed repo:team/tools"},
        {"id": "PVT_board", "after": "page-2", "filter": "is:issue is:closed repo:team/tools"},
    ]
    service.connect("chosen")
    assert (
        write(
            client,
            "post",
            "github-project-issues",
            {
                **filters,
                "cursor": filtered["next"],
            },
        ).status_code
        == 400
    )


def test_scope_recovery_and_csrf(client, service, monkeypatch):
    service.connect("chosen")
    url = reverse("github-projects")
    assert client.post(url, {"owner": "team"}, format="json").status_code == 403
    monkeypatch.setattr(
        service.client,
        "graphql",
        lambda *args, **kwargs: {"errors": [{"type": "INSUFFICIENT_SCOPES", "message": "secret"}]},
        raising=False,
    )
    response = write(client, "post", "github-projects", {"owner": "team"})
    assert response.status_code == 503
    assert response.json()["code"] == "project_scope_required"
    assert (
        "gh auth refresh --hostname github.com --scopes read:project" in response.json()["detail"]
    )
    assert "secret" not in response.content.decode()


def test_graphql_http_transport_uses_fixed_host_and_json_body():
    class Opener:
        def open(self, request, timeout):
            assert timeout == 15
            assert request.full_url == "https://api.github.com/graphql"
            assert request.get_method() == "POST"
            assert request.get_header("Authorization") == "Bearer fixture_token"
            assert request.get_header("Content-type") == "application/json"
            assert json.loads(request.data) == {
                "query": ISSUES_QUERY,
                "variables": {"id": "PVT_board", "after": None},
            }
            body = io.BytesIO(b'{"data": {}}')
            body.headers = Message()
            return body

    assert GitHubClient(opener=Opener()).graphql(
        "fixture_token",
        ISSUES_QUERY,
        id="PVT_board",
        after=None,
    ) == {"data": {}}
