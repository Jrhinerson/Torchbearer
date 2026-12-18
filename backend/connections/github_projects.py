"""Read GitHub Projects boards and the repository issues they contain."""

from datetime import datetime

from django.core import signing
from rest_framework.exceptions import ValidationError

from .api import LOGIN_PATTERN, GitHubRequestError
from .issues import REPOSITORY_PATTERN, issue_summary

CURSOR_SALT = "github-project-board-pagination"
PROJECT_SCOPE_HELP = (
    "GitHub Projects needs read:project access. Make the linked account active in gh, "
    "then run gh auth refresh --hostname github.com --scopes read:project and retry."
)
PROJECTS_QUERY = """
query TorchbearerProjects($owner: String!, $after: String) {
  repositoryOwner(login: $owner) {
    ... on ProjectV2Owner {
      projectsV2(first: 20, after: $after) {
        nodes { id title number }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}
"""
ISSUES_QUERY = """
query TorchbearerProjectIssues($id: ID!, $after: String, $filter: String!) {
  node(id: $id) {
    ... on ProjectV2 {
      items(first: 100, after: $after, query: $filter) {
        nodes {
          content {
            __typename
            ... on Issue {
              number title body state createdAt repository { nameWithOwner }
              assignees(first: 100) { nodes { login name avatarUrl } }
              labels(first: 20) { nodes { name } }
              milestone { title }
            }
          }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  }
}
"""


def _invalid_response():
    return GitHubRequestError("GitHub returned an invalid Projects response. Please try again.")


def _query(client, token, query, **variables):
    response = client.graphql(token, query, **variables)
    errors = response.get("errors")
    if errors:
        if not isinstance(errors, list) or any(not isinstance(error, dict) for error in errors):
            raise _invalid_response()
        codes = [error.get("type") for error in errors]
        if "INSUFFICIENT_SCOPES" in codes:
            raise GitHubRequestError(PROJECT_SCOPE_HELP, code="project_scope_required")
        if "RATE_LIMITED" in codes:
            raise GitHubRequestError(code="rate_limited")
        if "FORBIDDEN" in codes or "NOT_FOUND" in codes:
            raise GitHubRequestError(
                "GitHub could not open this owner or board. Check the linked account's access.",
                code="project_access",
            )
        raise GitHubRequestError("Could not load GitHub Projects. Please try again.")
    if not isinstance(data := response.get("data"), dict):
        raise _invalid_response()
    return data


def _decode(cursor, connection, context):
    if not cursor:
        return None
    try:
        identity, scope, after = signing.loads(cursor, salt=CURSOR_SALT, max_age=900)
        if (
            identity == str(connection.connection_id)
            and scope == context
            and isinstance(after, str)
        ):
            return after
    except ValueError, TypeError, signing.BadSignature:
        pass
    raise ValidationError({"cursor": "Reload the list to continue browsing."})


def _page(container, field, connection, context):
    if not isinstance(container, dict) or field not in container:
        raise GitHubRequestError(
            "GitHub could not find this owner or board.", code="project_access"
        )
    try:
        nodes = container[field]["nodes"]
        info = container[field]["pageInfo"]
        if not isinstance(nodes, list) or type(info["hasNextPage"]) is not bool:
            raise ValueError
        if not info["hasNextPage"]:
            return nodes, None
        after = info["endCursor"]
        if not isinstance(after, str) or not 0 < len(after) <= 2048:
            raise ValueError
    except KeyError, TypeError, ValueError:
        raise _invalid_response() from None
    return nodes, signing.dumps([str(connection.connection_id), context, after], salt=CURSOR_SALT)


def project_owners(client, token, connection):
    owners = [connection.login]
    seen = {connection.login.casefold()}
    page = 1
    has_next = True
    while has_next:
        rows, has_next = client.api_page("user/orgs", token, page=page, per_page=100)
        if not isinstance(rows, list):
            raise _invalid_response()
        for row in rows:
            login = row.get("login") if isinstance(row, dict) else None
            if (
                isinstance(login, str)
                and LOGIN_PATTERN.fullmatch(login)
                and login.casefold() not in seen
            ):
                owners.append(login)
                seen.add(login.casefold())
        page += 1
    return {"owners": owners}


def list_projects(client, token, connection, owner, cursor):
    context = ["projects", owner.lower()]
    after = _decode(cursor, connection, context)
    data = _query(client, token, PROJECTS_QUERY, owner=owner, after=after)
    rows, next_cursor = _page(data.get("repositoryOwner"), "projectsV2", connection, context)
    projects = [
        {"id": row["id"], "title": row["title"], "number": row["number"]}
        for row in rows
        if isinstance(row, dict)
        and isinstance(row.get("id"), str)
        and isinstance(row.get("title"), str)
        and type(row.get("number")) is int
    ]
    return {"items": projects, "next": next_cursor}


def project_issues(client, token, connection, project, repository, state, cursor):
    context = ["issues-newest", project, repository.lower(), state]
    offset = _decode(cursor, connection, context) or "0"
    if not offset.isdecimal():
        raise ValidationError({"cursor": "Reload the list to continue browsing."})
    offset = int(offset)
    filter_query = f"is:issue is:{state}"
    if repository:
        filter_query += f" repo:{repository}"
    rows = []
    after = None
    while True:
        data = _query(client, token, ISSUES_QUERY, id=project, after=after, filter=filter_query)
        entries, next_page = _page(data.get("node"), "items", connection, context)
        rows.extend(entries)
        if not next_page:
            break
        after = _decode(next_page, connection, context)
    issues = []
    for row in rows:
        issue = row.get("content") if isinstance(row, dict) else None
        if not isinstance(issue, dict) or issue.get("__typename") != "Issue":
            continue
        source = issue.get("repository")
        name = source.get("nameWithOwner") if isinstance(source, dict) else None
        if (
            isinstance(name, str)
            and REPOSITORY_PATTERN.fullmatch(name)
            and (not repository or name.lower() == repository.lower())
            and issue.get("state") == state.upper()
            and (
                item := issue_summary(
                    name,
                    {
                        **issue,
                        "assignees": (issue.get("assignees") or {}).get("nodes", []),
                        "labels": (issue.get("labels") or {}).get("nodes"),
                    },
                )
            )
        ):
            try:
                created = datetime.fromisoformat(issue["createdAt"])
                if created.tzinfo is None:
                    raise ValueError
            except KeyError, TypeError, ValueError:
                raise _invalid_response() from None
            issues.append((created, name.lower(), item["number"], item))
    issues.sort(key=lambda issue: issue[:3], reverse=True)
    next_cursor = (
        signing.dumps([str(connection.connection_id), context, str(offset + 20)], salt=CURSOR_SALT)
        if offset + 20 < len(issues)
        else None
    )
    return {"items": [issue[3] for issue in issues[offset : offset + 20]], "next": next_cursor}
