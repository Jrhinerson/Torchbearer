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
    return {
        "repositories": {key: repos[key] for key in ("status", "detail")},
        "projects": {key: projects[key] for key in ("status", "detail")},
        "pull_requests": {key: pulls[key] for key in ("status", "detail")},
        "checks": {key: checks[key] for key in ("status", "detail")},
        "git": _local_git(),
    }


def _check_runs(client, token, repository):
    default = client.repository_json(f"/repos/{repository}", token).get("default_branch")
    if not isinstance(default, str) or not default:
        raise GitHubRequestError("This repository has no default branch to check.")
    client.repository_json(
        f"/repos/{repository}/commits/{quote(default, safe='')}/check-runs?per_page=1", token
    )


def _local_git():
    from projects.github import canonical_origin
    from projects.models import Project
    from tasks.git import git

    if not which("git"):
        return {
            "status": "unavailable",
            "detail": "Install Git on the machine running Torchbearer.",
        }
    project = (
        Project.objects.active().filter(github_repository_id__isnull=False).order_by("name").first()
    )
    if not project:
        return {
            "status": "unknown",
            "detail": "Git is installed. Map a project to test its remote.",
        }
    try:
        origin = git(project.path, "remote", "get-url", "origin", timeout=3)
        if canonical_origin(origin) != project.github_repository.casefold():
            return {
                "status": "unavailable",
                "detail": f"{project.name} has a different Git origin.",
            }
        git(
            project.path,
            "-c",
            "credential.interactive=false",
            "ls-remote",
            "--",
            origin,
            "HEAD",
            timeout=8,
            noninteractive=True,
        )
    except ValueError:
        return {"status": "unavailable", "detail": f"Check the Git credentials for {project.name}."}
    return {
        "status": "available",
        "detail": f"Git access verified for {project.github_repository}.",
    }
