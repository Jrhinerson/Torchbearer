import re
from urllib.parse import urlsplit

from .api import LOGIN_PATTERN, GitHubRequestError

REPOSITORY_PATTERN = re.compile(r"\A[A-Za-z0-9-]{1,39}/(?!\.{1,2}\Z)[A-Za-z0-9_.-]{1,100}\Z")
MAX_ISSUE_NUMBER = 2**53 - 1
ISSUE_URL_PATTERN = re.compile(
    r"\Ahttps://github\.com/(?P<repository>[A-Za-z0-9-]{1,39}/[A-Za-z0-9_.-]{1,100})"
    r"/issues/(?P<number>[1-9][0-9]{0,15})/?(?:[?#][^\s]*)?\Z",
    re.I,
)


def parse_issue_url(url):
    match = ISSUE_URL_PATTERN.fullmatch(url)
    if match and REPOSITORY_PATTERN.fullmatch(match["repository"]):
        number = int(match["number"])
        if number <= MAX_ISSUE_NUMBER:
            return match["repository"], number
    return None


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
        summary = {
            "repository": repository,
            "number": number,
            "title": title.strip()[:200],
            "body": body[:10000] if isinstance(body, str) else "",
            "assignees": [
                item for user in entry.get("assignees") or [] if (item := assignee_summary(user))
            ],
        }
        if type(entry.get("id")) is int and 0 < entry["id"] < 2**63:
            summary["id"] = str(entry["id"])
        if isinstance(entry.get("state"), str) and entry["state"].lower() in {"open", "closed"}:
            summary["state"] = entry["state"].lower()
        if isinstance(labels := entry.get("labels"), list):
            summary["labels"] = [
                label["name"][:100]
                for label in labels
                if isinstance(label, dict) and isinstance(label.get("name"), str)
            ][:30]
        if isinstance(milestone := entry.get("milestone"), dict) and isinstance(
            milestone.get("title"), str
        ):
            summary["milestone"] = milestone["title"][:200]
        return summary
    return None


def read_issue(client, token, repository, number):
    entry = client.repository_json(f"/repos/{repository}/issues/{number}", token)
    summary = issue_summary(repository, entry)
    if not summary or summary["number"] != number or not summary.get("id"):
        raise GitHubRequestError("Choose an accessible GitHub issue.")
    if type(entry.get("comments")) is int and entry["comments"] > 0:
        summary["comment_count"] = entry["comments"]
    return summary


def repository_issues(client, token, repository, state, page, *, query="", label="", assignee=""):
    if query:
        phrase = query.replace('"', " ").replace("\\", " ").strip()
        terms = [f"repo:{repository}", "is:issue", f"is:{state}", f'"{phrase}"']
        if label:
            terms.append('label:"' + label.replace('"', "").replace("\\", "") + '"')
        if assignee:
            terms.append(f"assignee:{assignee}")
        data, has_next = client.api_page(
            "search/issues", token, page=page, per_page=20, q=" ".join(terms), sort="updated"
        )
        if not isinstance(data, dict):
            raise GitHubRequestError("GitHub returned invalid search results.")
        items = [
            item
            for entry in _entries(data.get("items"))
            if isinstance(entry.get("repository_url"), str)
            and entry["repository_url"].casefold()
            == f"https://api.github.com/repos/{repository}".casefold()
            and (item := issue_summary(repository, entry))
        ]
        return {"items": items, "has_next": has_next}
    filters = {}
    if label:
        filters["labels"] = label
    if assignee:
        filters["assignee"] = assignee
    data, has_next = client.api_page(
        f"repos/{repository}/issues",
        token,
        page=page,
        per_page=20,
        state=state,
        sort="updated",
        **filters,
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
