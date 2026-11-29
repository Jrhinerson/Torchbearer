import re

from .oauth import GitHubRequestError

REPOSITORY_PATTERN = re.compile(r"\A[A-Za-z0-9-]{1,39}/(?!\.{1,2}\Z)[A-Za-z0-9_.-]{1,100}\Z")
MAX_ISSUE_NUMBER = 2**53 - 1


def _entries(data, key=None):
    entries = data.get(key) if key and isinstance(data, dict) else data
    if not isinstance(entries, list) or any(not isinstance(entry, dict) for entry in entries):
        raise GitHubRequestError("GitHub returned an invalid list. Please try again.")
    return entries


def installations(client, token, page):
    data, has_next = client.api_page("user/installations", token, page=page, per_page=30)
    items = []
    for entry in _entries(data, "installations"):
        installation_id = entry.get("id")
        account = entry.get("account")
        login = account.get("login") if isinstance(account, dict) else None
        if (
            type(installation_id) is int
            and 0 < installation_id <= MAX_ISSUE_NUMBER
            and isinstance(login, str)
            and login
        ):
            items.append({"id": installation_id, "login": login})
    return {"items": items, "has_next": has_next}


def repositories(client, token, installation_id, page):
    data, has_next = client.api_page(
        f"user/installations/{installation_id}/repositories", token, page=page, per_page=30
    )
    items = []
    for entry in _entries(data, "repositories"):
        name = entry.get("full_name")
        if isinstance(name, str) and REPOSITORY_PATTERN.fullmatch(name):
            items.append({"name": name})
    return {"items": items, "has_next": has_next}


def repository_issues(client, token, repository, state, page):
    data, has_next = client.api_page(
        f"repos/{repository}/issues", token, page=page, per_page=20, state=state, sort="updated"
    )
    items = []
    for entry in _entries(data):
        number, title, body = entry.get("number"), entry.get("title"), entry.get("body")
        if (
            "pull_request" not in entry
            and type(number) is int
            and 0 < number <= MAX_ISSUE_NUMBER
            and isinstance(title, str)
            and title.strip()
        ):
            items.append(
                {
                    "repository": repository,
                    "number": number,
                    "title": title.strip()[:200],
                    "body": body[:10000] if isinstance(body, str) else "",
                }
            )
    return {"items": items, "has_next": has_next}
