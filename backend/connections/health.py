from shutil import which
from urllib.parse import quote

from . import github_projects
from .api import GitHubRequestError
from .repositories import repository_page


def _probe(operation, detail):
    try:
        return {"status": "available", "detail": detail, "result": operation()}
    except GitHubRequestError as error:
        if error.code == "unauthorized":
            raise
        return {"status": "unavailable", "detail": str(error), "result": None}


def connection_health(client, token, connection):
    repos = _probe(
        lambda: repository_page(client, token, 1, page_size=1), "Repository access verified."
    )
    projects = _probe(
        lambda: github_projects.list_projects(client, token, connection, connection.login, ""),
        "GitHub Projects access verified.",
    )
    sample = repos["result"][0] if repos["result"] else []
    if sample:
        repository = sample[0]["name"]
        pulls = _probe(
            lambda: client.api_page(f"repos/{repository}/pulls", token, page=1, per_page=1),
            f"Pull request access verified for {repository}.",
        )
        checks = _probe(
            lambda: _check_runs(client, token, repository),
            f"Check access verified for {repository}.",
        )
    else:
        pulls = checks = {"status": "unknown", "detail": "No accessible repository to test."}
    git_available = bool(which("git"))
    return {
        "repositories": {key: repos[key] for key in ("status", "detail")},
        "projects": {key: projects[key] for key in ("status", "detail")},
        "pull_requests": {key: pulls[key] for key in ("status", "detail")},
        "checks": {key: checks[key] for key in ("status", "detail")},
        "git": {
            "status": "available" if git_available else "unavailable",
            "detail": "Git is installed. Repository credentials are checked separately."
            if git_available
            else "Install Git on the machine running Torchbearer.",
        },
    }


def _check_runs(client, token, repository):
    default = client.repository_json(f"/repos/{repository}", token).get("default_branch")
    if not isinstance(default, str) or not default:
        raise GitHubRequestError("This repository has no default branch to check.")
    client.repository_json(
        f"/repos/{repository}/commits/{quote(default, safe='')}/check-runs?per_page=1", token
    )
