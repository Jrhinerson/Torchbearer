from types import SimpleNamespace
from uuid import uuid4

import pytest
from rest_framework.exceptions import ValidationError

from . import repositories


def test_repository_pages_are_bound_to_connection_and_return_only_safe_metadata(monkeypatch):
    class Client:
        def repository_json(self, path, token, *, listing=False):
            assert token == "fixture-token"
            if listing:
                assert path.startswith("/user/repos?per_page=20")
                return [
                    {"full_name": f"owner/project-{i}", "temp_clone_token": "ignored"}
                    for i in range(20)
                ]
            assert path == "/repos/owner/project"
            return {"full_name": "owner/project", "private": True, "clone_url": "ignored"}

    connection = SimpleNamespace(credential_id=uuid4())
    monkeypatch.setattr(
        repositories.github,
        "repository_query",
        lambda query: query(Client(), "fixture-token", connection),
    )
    first = repositories.discover_repositories()
    assert len(first["repositories"]) == 20
    assert first["next"]
    assert repositories.discover_repositories(cursor=first["next"])["next"] != first["next"]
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
    connection.credential_id = uuid4()
    with pytest.raises(ValidationError, match="Reload the list"):
        repositories.discover_repositories(cursor=first["next"])
