import re

from .api import GitHubRequestError

REPOSITORY_PATTERN = re.compile(r"\A[A-Za-z0-9-]{1,39}/(?!\.{1,2}\Z)[A-Za-z0-9_.-]{1,100}\Z")
MAX_ISSUE_NUMBER = 2**53 - 1


def _entries(data):
    if not isinstance(data, list) or any(not isinstance(entry, dict) for entry in data):
        raise GitHubRequestError("GitHub returned an invalid list. Please try again.")
    return data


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
