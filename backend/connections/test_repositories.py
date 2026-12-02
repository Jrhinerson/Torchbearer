from types import SimpleNamespace
from uuid import uuid4

import pytest
from rest_framework.exceptions import ValidationError

from . import repositories


def test_repository_pages_are_bound_to_connection_and_return_only_safe_metadata(monkeypatch):
    class Client:
        def api_page(self, path, token, *, page, **query):
            assert path == "user/repos"
            assert token == "fixture-token"
            assert query == {"per_page": 20, "sort": "full_name", "direction": "asc"}
            return [{"full_name": "team/project", "temp_clone_token": "ignored"}], page == 1

        def repository_json(self, path, token):
            assert token == "fixture-token"
            assert path == "/repos/owner/project"
            return {"full_name": "owner/project", "private": True, "clone_url": "ignored"}

    connection = SimpleNamespace(connection_id=uuid4())
    monkeypatch.setattr(
        repositories.github,
        "repository_query",
        lambda query: query(Client(), "fixture-token", connection),
    )
    first = repositories.discover_repositories()
    assert first["repositories"][0]["name"] == "team/project"
    assert "temp_clone_token" not in first["repositories"][0]
    assert first["next"]
    assert repositories.discover_repositories(cursor=first["next"])["next"] is None
    assert repositories.discover_repositories(
        repository="https://github.com/owner/project/tree/main"
    ) == {
        "repositories": [
            {
                "name": "owner/project",
                "private": True,
                "clone_url": "https://github.com/owner/project.git",
                "ssh_url": "git@github.com:owner/project.git",
            }
        ],
        "next": None,
    }
    connection.connection_id = uuid4()
    with pytest.raises(ValidationError, match="Reload the list"):
        repositories.discover_repositories(cursor=first["next"])
