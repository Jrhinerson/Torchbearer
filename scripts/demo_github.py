"""Fictional GitHub transport scoped to the interactive demo process."""

from urllib.parse import urlsplit


def repo_name(project_name):
    return "demo/" + project_name.lower().replace(" ", "-")


REPOSITORIES = {
    repo_name(name): 100 + i
    for i, name in enumerate(("Atlas API", "Ledger", "Harbor", "Torchbearer"))
}


class DemoGitHub:
    def __init__(self, issues, data_dir):
        self.issues = {
            number: {"id": 5000 + number, "number": number, "title": title, "body": body}
            for number, title, body in issues
        }
        self.issues[135]["body"] += (
            "\n\n### Acceptance criteria\n\n- [ ] Deduplicate retries after a worker restart."
        )
        self.issues[135]["comments"] = 1
        self.issues[196] = {
            "id": 5196,
            "number": 196,
            "title": "Clarify large-export timeout policy",
            "body": "Track exports longer than 60 seconds in the replacement issue.",
            "state": "closed",
        }
        self.data_dir = data_dir
        self.pulls = {}
        self.expired = False

    def repository_query(self, operation):
        from connections.connection import ReconnectRequired
        from connections.models import GitHubConnection

        connection = GitHubConnection.objects.first()
        if self.expired or not connection:
            raise ReconnectRequired("Reconnect the fictional GitHub account.")
        return operation(self, "fictional-demo-token", connection)

    def remote(self, path, repository):
        from tasks.workflow import Conflict

        if repository not in REPOSITORIES or not path.resolve().is_relative_to(self.data_dir):
            raise Conflict("Use a fictional demo repository.")
        return str(self.data_dir / "github-remotes" / f"{REPOSITORIES[repository]}.git")

    def issue(self, repository, number):
        from connections.api import GitHubRequestError

        if repository not in REPOSITORIES or number not in self.issues:
            raise GitHubRequestError("This issue is outside the fictional demo.")
        return {
            "state": "open",
            "labels": [{"name": "Bug" if number % 2 else "Enhancement"}],
            "milestone": {"title": "Sprint 24"},
            "repository_url": f"https://api.github.com/repos/{repository}",
            **self.issues[number],
            "id": REPOSITORIES[repository] * 1000 + number,
        }

    def repository_json(self, path, token, *, listing=False):
        from connections.api import GitHubRequestError

        pieces = urlsplit(path).path.strip("/").split("/")
        if pieces[0] != "repos" or len(pieces) < 3:
            raise GitHubRequestError("This resource is outside the fictional demo.")
        repository = "/".join(pieces[1:3])
        if repository not in REPOSITORIES:
            raise GitHubRequestError("This repository is outside the fictional demo.")
        if len(pieces) == 3:
            return {
                "id": REPOSITORIES[repository],
                "full_name": repository,
                "default_branch": "main",
                "permissions": {"push": True},
            }
        if pieces[3] == "issues" and len(pieces) == 5:
            return self.issue(repository, int(pieces[4]))
        if pieces[3:] == ["issues", "135", "comments"] and listing:
            return [
                {
                    "id": 301,
                    "body": "Can we also test a retry after a worker restart?",
                    "user": {"login": "maya"},
                }
            ]
        if pieces[3] == "pulls" and len(pieces) == 5:
            pull = self.pulls.get((repository, int(pieces[4])))
            if pull:
                return pull
        raise GitHubRequestError("This resource is outside the fictional demo.")

    def api_page(self, path, token, *, page, per_page, **query):
        parts = path.strip("/").split("/")
        repository = "/".join(parts[1:3])
        if parts[3:] == ["pulls"]:
            pulls = [
                item
                for (repo, _), item in self.pulls.items()
                if repo == repository
                and query.get("head") == f"{repo.split('/')[0]}:{item['head']['ref']}"
                and query.get("base") == item["base"]["ref"]
            ]
            return pulls, False
        if parts[3:4] == ["commits"]:
            pull = next(
                (
                    item
                    for (repo, _), item in self.pulls.items()
                    if repo == repository and item["head"]["sha"] == parts[4]
                ),
                None,
            )
            if not pull:
                return {"check_runs": []}, False
            failed = pull["number"] == 152
            runs = [
                {
                    "id": pull["number"] * 10,
                    "name": "Integration tests · Windows",
                    "status": "completed",
                    "conclusion": "failure" if failed else "success",
                    "output": {
                        "text": "tests/test_webhooks.py:84\nExpected one delivery, received two."
                        if failed
                        else "12 integration tests passed in the fictional run."
                    },
                }
            ]
            return {"check_runs": runs}, False
        return [], False

    def add_pull(self, repository, number, branch, sha, *, base="main", merged=False):
        repo = {"id": REPOSITORIES[repository], "full_name": repository}
        pull = {
            "number": number,
            "merged": merged,
            "draft": not merged,
            "state": "closed" if merged else "open",
            "base": {"repo": repo, "ref": base},
            "head": {"repo": repo, "ref": branch, "sha": sha},
        }
        self.pulls[repository, number] = pull
        return pull

    def repository_post(self, path, token, body):
        from connections.api import GitHubRequestError
        from tasks.git import git

        pieces = path.strip("/").split("/")
        repository = "/".join(pieces[1:3])
        if repository not in REPOSITORIES or pieces[3:] != ["pulls"] or not body.get("draft"):
            raise GitHubRequestError("Only fictional draft pull requests are available.")
        bare = self.data_dir / "github-remotes" / f"{REPOSITORIES[repository]}.git"
        sha = git(bare, "rev-parse", f"refs/heads/{body['head']}")
        return self.add_pull(
            repository, len(self.pulls) + 160, body["head"], sha, base=body["base"]
        )
