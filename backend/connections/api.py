"""Fixed-host HTTP requests to GitHub. Credentials are passed per request."""

import json
import re
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

API_URL = "https://api.github.com"
USER_URL = f"{API_URL}/user"
MAX_RESPONSE_BYTES = 65536
LOGIN_PATTERN = re.compile(r"\A[A-Za-z0-9][A-Za-z0-9-]{0,38}\Z")


class GitHubRequestError(Exception):
    def __init__(
        self, message="Could not reach GitHub. Please try again.", *, code="", retry_after=0
    ):
        super().__init__(message)
        self.code = code
        self.retry_after = retry_after


def secret_string(value):
    if (
        not isinstance(value, str)
        or not value
        or len(value) > 4096
        or any(c.isspace() for c in value)
    ):
        raise GitHubRequestError("GitHub returned invalid credentials. Connect again.")
    return value


class NoRedirects(HTTPRedirectHandler):
    # Never forward access tokens or refresh tokens through an HTTP redirect.
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class GitHubClient:
    repository_access_message = (
        "GitHub could not open this repository. Check the linked account's repository access."
    )
    list_access_message = (
        "GitHub could not open this list. Check the linked account's repository and issue access."
    )

    def __init__(self, *, opener=None):
        self.opener = opener or build_opener(NoRedirects())

    def _json(self, url, *, form=None, token=None):
        data, _ = self._request_json(url, form=form, token=token)
        return data

    def api_page(self, path, token, *, page, per_page, **query):
        params = urlencode({"page": page, "per_page": per_page, **query})
        data, link = self._request_json(f"{API_URL}/{path}?{params}", token=token, paginated=True)
        # Use GitHub's indicator, but build subsequent URLs ourselves.
        return data, any('rel="next"' in entry for entry in link.split(","))

    def _request_json(
        self,
        url,
        *,
        form=None,
        json_body=None,
        token=None,
        paginated=False,
        listing=False,
        repository=False,
    ):
        headers = {"Accept": "application/json", "User-Agent": "Torchbearer"}
        if token:
            headers.update(
                Authorization=f"Bearer {secret_string(token)}",
                Accept="application/vnd.github+json",
                **{"X-GitHub-Api-Version": "2026-03-10"},
            )
        data = None
        if json_body is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(json_body).encode()
        elif form is not None:
            headers["Content-Type"] = "application/x-www-form-urlencoded"
            data = urlencode(form).encode()
        request = Request(url, data=data, headers=headers)
        try:
            response = self.opener.open(request, timeout=15)
        except HTTPError as error:
            if error.code == 401 and token:
                error.close()
                raise GitHubRequestError(
                    "GitHub authorization is no longer valid. Connect again.", code="unauthorized"
                ) from None
            if repository and (
                error.code == 404
                or (
                    error.code == 403
                    and not (
                        error.headers.get("Retry-After")
                        or error.headers.get("X-RateLimit-Remaining") == "0"
                    )
                )
            ):
                error.close()
                raise GitHubRequestError(
                    self.repository_access_message,
                    code="repository_access",
                ) from None
            if form is not None and error.code in {400, 401, 403}:
                response = error
            else:
                if paginated and (
                    error.code in {404, 410}
                    or (
                        error.code == 403
                        and not error.headers.get("Retry-After")
                        and error.headers.get("X-RateLimit-Remaining") != "0"
                    )
                ):
                    error.close()
                    raise GitHubRequestError(
                        self.list_access_message,
                        code="access_denied",
                    ) from None
                retry = error.headers.get("Retry-After", "0")
                retry_after = min(300, max(1, int(retry))) if retry.isdigit() else 60
                code = "rate_limited" if error.code in {403, 429} else "unavailable"
                error.close()
                raise GitHubRequestError(
                    "GitHub is temporarily unavailable. Please try again.",
                    code=code,
                    retry_after=retry_after,
                ) from None
        except OSError, URLError, TimeoutError:
            raise GitHubRequestError() from None
        try:
            # Repository pages can include multiple full issue bodies.
            limit = MAX_RESPONSE_BYTES * (64 if paginated or json_body else 8 if listing else 1)
            with response:
                raw = response.read(limit + 1)
                link = response.headers.get("Link", "") if paginated else ""
            if len(raw) > limit:
                raise ValueError
            data = json.loads(raw)
            if not isinstance(data, (dict, list) if paginated else (list if listing else dict)):
                raise ValueError
            return data, link
        except ValueError, OSError:
            raise GitHubRequestError(
                "GitHub returned an invalid response. Please try again."
            ) from None

    def repository_json(self, path, token, *, listing=False):
        data, _ = self._request_json(
            f"{API_URL}{path}", token=token, listing=listing, repository=True
        )
        return data

    def graphql(self, token, query, **variables):
        data, _ = self._request_json(
            f"{API_URL}/graphql", token=token, json_body={"query": query, "variables": variables}
        )
        return data

    def user(self, token):
        data = self._json(USER_URL, token=token)
        try:
            if (
                isinstance(data["id"], bool)
                or not isinstance(data["id"], int)
                or not 0 < data["id"] < 2**63
                or not isinstance(data["login"], str)
                or not LOGIN_PATTERN.fullmatch(data["login"])
                or (data.get("name") is not None and not isinstance(data["name"], str))
            ):
                raise ValueError
            return {
                "account_id": data["id"],
                "login": data["login"],
                "name": (data.get("name") or "")[:255],
            }
        except KeyError, TypeError, ValueError:
            raise GitHubRequestError(
                "Could not verify the GitHub account. Connect again."
            ) from None
