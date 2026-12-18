import hashlib
import re

from django.core import signing
from rest_framework.exceptions import ValidationError

from .api import GitHubRequestError
from .connection import github

PAGE_SIZE = 20
REPO_NAME = r"[a-zA-Z0-9-]{1,39}/[a-zA-Z0-9_.-]{1,100}"
CURSOR_SALT = "github-project-repositories"


def repository_summary(data):
    if not isinstance(data, dict):
        return None
    name = data.get("full_name")
    if (
        not isinstance(name, str)
        or not re.fullmatch(REPO_NAME, name)
        or name.split("/")[1] in {".", ".."}
    ):
        return None
    return {
        "name": name,
        "private": data.get("private") is True,
        "clone_url": f"https://github.com/{name}.git",
        "ssh_url": f"git@github.com:{name}.git",
    }


def parse_repository(value):
    match = re.fullmatch(
        rf"(?:https://github\.com/)?(?P<name>{REPO_NAME})(?:/[^\s?#]*)?(?:[?#][^\s]*)?",
        value,
        re.I,
    )
    name = match["name"].removesuffix(".git") if match else ""
    if not re.fullmatch(REPO_NAME, name) or name.split("/")[1] in {".", ".."}:
        raise ValidationError({"repository": "Enter owner/repository or a GitHub repository URL."})
    return name


def repository_page(client, token, page, *, page_size=PAGE_SIZE):
    data, has_next = client.api_page(
        "user/repos", token, page=page, per_page=page_size, sort="full_name", direction="asc"
    )
    if not isinstance(data, list):
        raise GitHubRequestError("GitHub returned an invalid repository list. Please try again.")
    return [item for row in data if (item := repository_summary(row))], has_next


def discover_repositories(repository="", cursor=""):
    def query(client, token, connection):
        if repository:
            name = parse_repository(repository)
            result = repository_summary(client.repository_json(f"/repos/{name}", token))
            return {"repositories": [result] if result else [], "next": None}

        generation = hashlib.sha256(connection.connection_id.bytes).hexdigest()
        page = 1
        if cursor:
            try:
                cursor_generation, page = signing.loads(cursor, salt=CURSOR_SALT, max_age=900)
                if cursor_generation != generation or not isinstance(page, int) or page < 2:
                    raise ValueError
            except ValueError, TypeError, signing.BadSignature:
                raise ValidationError({"cursor": "Reload the list to continue browsing."}) from None
        results, has_next = repository_page(client, token, page)
        next_cursor = signing.dumps([generation, page + 1], salt=CURSOR_SALT) if has_next else None
        return {"repositories": results, "next": next_cursor}

    return github.repository_query(query)
