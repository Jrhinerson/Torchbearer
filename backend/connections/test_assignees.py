from .api import GitHubRequestError
from .issues import assignee_summary, repository_issues


def test_repository_assignees_have_names_and_reuse_profile_lookups():
    class Client:
        calls = []

        def api_page(self, path, token, **query):
            return [
                {
                    "number": 1,
                    "title": "Assigned",
                    "assignees": [
                        {
                            "login": "maya",
                            "avatar_url": "https://avatars.githubusercontent.com/u/1",
                        },
                        {
                            "login": "alex",
                            "avatar_url": "https://avatars.githubusercontent.com/u/2",
                        },
                    ],
                },
                {"number": 2, "title": "Also assigned", "assignees": [{"login": "maya"}]},
                {"number": 3, "title": "Unassigned", "assignees": []},
            ], False

        def repository_json(self, path, token):
            self.calls.append(path)
            return {
                "login": path.split("/")[-1],
                "name": "Maya Chen" if path.endswith("maya") else None,
            }

    client = Client()
    result = repository_issues(client, "fixture", "team/app", "open", 1)
    assert client.calls == ["/users/maya", "/users/alex"]
    assert result["items"][0]["assignees"] == [
        {
            "login": "maya",
            "name": "Maya Chen",
            "avatar_url": "https://avatars.githubusercontent.com/u/1",
        },
        {
            "login": "alex",
            "name": "alex",
            "avatar_url": "https://avatars.githubusercontent.com/u/2",
        },
    ]
    assert result["items"][1]["assignees"][0]["name"] == "Maya Chen"
    assert result["items"][2]["assignees"] == []


def test_unavailable_profile_keeps_assignment_and_untrusted_avatar_is_removed():
    class Client:
        def api_page(self, *args, **kwargs):
            return [{"number": 1, "title": "Assigned", "assignees": [{"login": "maya"}]}], False

        def repository_json(self, *args):
            raise GitHubRequestError()

    result = repository_issues(Client(), "fixture", "team/app", "open", 1)
    assert result["items"][0]["assignees"] == [{"login": "maya", "name": "maya", "avatar_url": ""}]
    assert (
        assignee_summary({"login": "maya", "avatar_url": "https://other.example/picture"})[
            "avatar_url"
        ]
        == ""
    )
