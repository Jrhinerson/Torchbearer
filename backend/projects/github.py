"""Normalize verified GitHub destinations and derive new task settings."""

import re
from urllib.parse import urlsplit

from connections.api import GitHubRequestError
from connections.connection import github
from connections.issues import REPOSITORY_PATTERN
from connections.repositories import parse_repository
from django.utils.text import slugify
from rest_framework.exceptions import ValidationError
from tasks.git import git

from .readiness import project_readiness

SCP_ORIGIN = re.compile(r"git@github\.com:(?P<name>[^\s]+)", re.I)
PATTERN = re.compile(r"(?:[A-Za-z0-9/_-]|\.(?!\.)|\{issue\}|\{slug\})+")


def canonical_origin(value):
    if match := SCP_ORIGIN.fullmatch(value):
        path = match["name"]
    else:
        try:
            url = urlsplit(value)
            if (
                url.scheme not in {"https", "ssh"}
                or url.hostname != "github.com"
                or url.port not in (None, 22 if url.scheme == "ssh" else 443)
                or url.username not in ({None, "git"} if url.scheme == "ssh" else {None})
                or url.password is not None
                or url.query
                or url.fragment
            ):
                return ""
            path = url.path.removeprefix("/")
        except ValueError:
            return ""
    path = path.rstrip("/").removesuffix(".git")
    return path.casefold() if REPOSITORY_PATTERN.fullmatch(path) else ""


def project_origin(project):
    try:
        return canonical_origin(git(project.path, "remote", "get-url", "origin", timeout=3))
    except ValueError:
        return ""


def repository_identity(client, token, repository):
    record = client.repository_json(f"/repos/{repository}", token)
    name, repository_id = record.get("full_name"), record.get("id")
    if (
        not isinstance(name, str)
        or not REPOSITORY_PATTERN.fullmatch(name)
        or type(repository_id) is not int
        or not 0 < repository_id < 2**63
    ):
        raise GitHubRequestError("GitHub did not return a verified repository.")
    return name, repository_id


def match_projects(projects, repository, repository_id):
    matches = []
    for project in projects:
        if project_readiness(project) != "ready":
            continue
        origin = project_origin(project)
        if project.github_repository_id:
            matched = project.github_repository_id == repository_id and (
                not origin or origin == repository.casefold()
            )
        else:
            matched = origin == repository.casefold()
        if matched:
            matches.append(project)
    return matches


def branch_name(pattern, number, title):
    if not PATTERN.fullmatch(pattern) or not any(
        field in pattern for field in ("{issue}", "{slug}")
    ):
        raise ValidationError(
            {"github_branch_pattern": "Use {issue} or {slug} in the branch name."}
        )
    return pattern.replace("{issue}", str(number)).replace("{slug}", slugify(title)[:60] or "issue")


def verify_settings(project, changes):
    if "github_repository" in changes:
        value = changes["github_repository"]
        changes["github_repository"], changes["github_repository_id"] = (
            github.read(
                lambda client, token: repository_identity(client, token, parse_repository(value))
            )
            if value
            else ("", None)
        )
    if pattern := changes.get("github_branch_pattern"):
        example = branch_name(pattern, 135, "Fix duplicate webhook deliveries")
        try:
            git(project.path, "check-ref-format", "--branch", example, timeout=3)
        except ValueError as error:
            raise ValidationError(
                {"github_branch_pattern": "Enter a valid Git branch pattern."}
            ) from error
    if base := changes.get("github_base_branch"):
        from tasks.git import branch_commit

        try:
            branch_commit(project.path, base)
        except ValueError as error:
            raise ValidationError({"github_base_branch": str(error)}) from error
    if node := changes.get("github_project_node"):
        from connections.github_projects import _query

        data = github.read(
            lambda client, token: _query(
                client,
                token,
                "query($id: ID!) { node(id: $id) { __typename } }",
                id=node,
            )
        )
        if (data.get("node") or {}).get("__typename") != "ProjectV2":
            raise ValidationError(
                {"github_project_node": "Choose a GitHub Project you can access."}
            )
    return changes
