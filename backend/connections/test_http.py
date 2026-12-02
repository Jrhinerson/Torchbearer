import io
import json
from email.message import Message
from urllib.error import HTTPError, URLError

import pytest

from .api import USER_URL, GitHubClient, GitHubRequestError, NoRedirects


class FakeOpener:
    def __init__(self, response):
        self.response = response

    def open(self, request, timeout):
        assert timeout == 15
        assert request.get_header("Authorization") == "Bearer fixture_token"
        if isinstance(self.response, Exception):
            raise self.response
        body = io.BytesIO(
            self.response
            if isinstance(self.response, bytes)
            else json.dumps(self.response).encode()
        )
        body.headers = Message()
        body.headers["Link"] = '<https://api.github.com/next>; rel="next"'
        return body


def test_account_identity_and_paginated_issue_transport():
    assert GitHubClient(opener=FakeOpener({"id": 42, "login": "octo"})).user("fixture_token") == {
        "account_id": 42,
        "login": "octo",
        "name": "",
    }
    client = GitHubClient(opener=FakeOpener([{"number": 42}]))
    assert client.api_page("repos/team/app/issues", "fixture_token", page=1, per_page=20) == (
        [{"number": 42}],
        True,
    )


@pytest.mark.parametrize(
    "response",
    [
        b"not-json-sensitive",
        b"x" * 65537,
        b"[]",
        {"id": True, "login": "octo"},
        {"id": 42, "login": "../other"},
        {"id": 42, "login": "octo", "name": []},
        URLError("sensitive network detail"),
    ],
)
def test_invalid_http_and_identity_responses_are_sanitized(response):
    with pytest.raises(GitHubRequestError) as caught:
        GitHubClient(opener=FakeOpener(response)).user("fixture_token")
    assert "sensitive" not in str(caught.value)


@pytest.mark.parametrize(
    ("status", "headers", "code"),
    [
        (401, {}, "unauthorized"),
        (429, {"Retry-After": "45"}, "rate_limited"),
        (302, {"Location": "https://other.example"}, "unavailable"),
    ],
)
def test_errors_and_redirects_never_expose_credentials(status, headers, code):
    error = HTTPError(USER_URL, status, "sensitive", headers, io.BytesIO(b"sensitive"))
    with pytest.raises(GitHubRequestError) as caught:
        GitHubClient(opener=FakeOpener(error)).user("fixture_token")
    assert caught.value.code == code
    assert "sensitive" not in str(caught.value)
    assert NoRedirects().redirect_request(None, None, 302, "", {}, "https://other.example") is None
