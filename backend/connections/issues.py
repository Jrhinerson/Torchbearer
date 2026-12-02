import re
from urllib.parse import urlsplit

from .api import LOGIN_PATTERN, GitHubRequestError

REPOSITORY_PATTERN = re.compile(r"\A[A-Za-z0-9-]{1,39}/(?!\.{1,2}\Z)[A-Za-z0-9_.-]{1,100}\Z")
MAX_ISSUE_NUMBER = 2**53 - 1


def assignee_summary(entry):
    if not isinstance(entry, dict):
        return None
    login = entry.get("login")
    if not isinstance(login, str) or not LOGIN_PATTERN.fullmatch(login):
        return None
    name = entry.get("name")
    avatar = entry.get("avatarUrl", entry.get("avatar_url", ""))
    try:
        url = urlsplit(avatar)
        if url.scheme != "https" or url.netloc != "avatars.githubusercontent.com":
            avatar = ""
    except ValueError, TypeError, AttributeError:
        avatar = ""
    return {
        "login": login,
        "name": name.strip()[:255] if isinstance(name, str) and name.strip() else login,
        "avatar_url": avatar,
    }


def _entries(data):
    if not isinstance(data, list) or any(not isinstance(entry, dict) for entry in data):
        raise GitHubRequestError("GitHub returned an invalid list. Please try again.")
    return data


def issue_summary(repository, entry):
    number, title, body = entry.get("number"), entry.get("title"), entry.get("body")
    if (
        "pull_request" not in entry
        and type(number) is int
        and 0 < number <= MAX_ISSUE_NUMBER
        and isinstance(title, str)
        and title.strip()
    ):
        return {
            "repository": repository,
            "number": number,
            "title": title.strip()[:200],
            "body": body[:10000] if isinstance(body, str) else "",
            "assignees": [
                item for user in entry.get("assignees", []) if (item := assignee_summary(user))
            ],
        }
    return None


def repository_issues(client, token, repository, state, page):
    data, has_next = client.api_page(
        f"repos/{repository}/issues", token, page=page, per_page=20, state=state, sort="updated"
    )
    profiles = {}
    items = []
    for entry in _entries(data):
        item = issue_summary(repository, entry)
        if not item:
            continue
        for assignee in item["assignees"]:
            login = assignee["login"]
            if login not in profiles:
                try:
                    profile = client.repository_json(f"/users/{login}", token)
                    profiles[login] = assignee_summary({**assignee, **profile})
                except GitHubRequestError as error:
                    if error.code in {"unauthorized", "rate_limited"}:
                        raise
                    profiles[login] = None
            if profiles[login]:
                assignee.update(profiles[login])
        items.append(item)
    return {"items": items, "has_next": has_next}
