import threading
from concurrent.futures import ThreadPoolExecutor

import pytest
from django.urls import reverse
from rest_framework.test import APIClient

from . import views
from .api import GitHubRequestError
from .cli import LOGIN_HELP, GitHubCLIError
from .connection import GitHubService, ReconnectRequired
from .models import GitHubConnection

pytestmark = pytest.mark.django_db


class FakeCLI:
    def __init__(self):
        self.logins = []

    def accounts(self):
        return [{"login": "first", "active": True}, {"login": "chosen", "active": False}]

    def token(self, login):
        self.logins.append(login)
        return f"fixture_{login}"


class FakeGitHub:
    def user(self, token):
        assert token.startswith("fixture_")
        login = token.removeprefix("fixture_")
        return {"login": login, "account_id": {"first": 1, "chosen": 42}[login], "name": login}


@pytest.fixture
def service(settings, monkeypatch):
    settings.TORCHBEARER_GITHUB_CLI_ENABLED = True
    result = GitHubService(cli=FakeCLI(), client=FakeGitHub())
    monkeypatch.setattr(views, "github", result)
    return result


@pytest.fixture
def client():
    return APIClient(enforce_csrf_checks=True)


def write(client, method, name, data=None):
    csrf = client.get("/api/v1/csrf/").json()["csrfToken"]
    return getattr(client, method)(reverse(name), data, format="json", HTTP_X_CSRFTOKEN=csrf)


def test_link_selected_account_and_unlink_without_using_global_active_account(client, service):
    status = client.get(reverse("github-connection"))
    assert status["Cache-Control"] == "no-store"
    assert status.json()["account"] is None
    assert write(client, "post", "github-scan").json() == {
        "accounts": service.cli.accounts(),
        "guidance": "",
    }
    assert not service.cli.logins
    response = write(client, "post", "github-connect", {"login": "chosen"})
    assert response.status_code == 200
    assert "fixture_" not in response.content.decode()
    assert response.json()["account"]["id"] == 42
    saved = GitHubConnection.objects.get()
    assert saved.cli_login == saved.login == "chosen"
    assert service.cli.logins == ["chosen"]
    restarted = GitHubService(cli=FakeCLI(), client=FakeGitHub())
    assert restarted.verify()["account"]["id"] == 42
    assert restarted.cli.logins == ["chosen"]
    assert write(client, "delete", "github-connection").json()["account"] is None
    assert not GitHubConnection.objects.exists()
    assert service.cli.logins == ["chosen"]


def test_connection_health_keeps_repository_access_when_projects_scope_is_missing(
    client, service, monkeypatch
):
    write(client, "post", "github-connect", {"login": "chosen"})

    def api_page(path, token, *, page, per_page, **query):
        assert token == "fixture_chosen"
        assert page == per_page == 1
        return ([{"full_name": "team/project"}] if path == "user/repos" else []), False

    def repository_json(path, token):
        assert token == "fixture_chosen"
        return {"default_branch": "main"} if path == "/repos/team/project" else {}

    monkeypatch.setattr(service.client, "api_page", api_page, raising=False)
    monkeypatch.setattr(service.client, "repository_json", repository_json, raising=False)
    monkeypatch.setattr(
        service.client,
        "graphql",
        lambda *args, **kwargs: {"errors": [{"type": "INSUFFICIENT_SCOPES"}]},
        raising=False,
    )
    response = write(client, "post", "github-health")
    assert response.status_code == 200
    assert response.json()["repositories"]["status"] == "available"
    assert response.json()["checks"]["status"] == "available"
    assert "read:project" in response.json()["projects"]["detail"]
    assert response.json()["projects"]["status"] == "unavailable"


def test_scan_uses_actionable_errors_and_never_links(client, service, monkeypatch):
    monkeypatch.setattr(service.cli, "accounts", lambda: [])
    assert write(client, "post", "github-scan").json() == {"accounts": [], "guidance": LOGIN_HELP}
    for code in ("missing_cli", "outdated_cli", "unavailable"):

        def fail(code=code):
            raise GitHubCLIError(code, "safe instruction")

        monkeypatch.setattr(service.cli, "accounts", fail)
        response = write(client, "post", "github-scan")
        assert response.status_code == 503
        assert response.json() == {"detail": "safe instruction", "code": code}
    assert not GitHubConnection.objects.exists()


@pytest.mark.parametrize(
    ("method", "route"),
    [
        ("post", "github-scan"),
        ("post", "github-connect"),
        ("post", "github-auto-connect"),
        ("post", "github-verify"),
        ("post", "github-browse"),
        ("delete", "github-connection"),
    ],
)
def test_connection_mutations_require_csrf(client, service, method, route):
    assert getattr(client, method)(reverse(route), {}, format="json").status_code == 403
    assert not service.cli.logins


def test_disabled_service_and_bad_input_do_not_read_cli(client, service, settings):
    assert write(client, "post", "github-connect", {"login": "--bad"}).status_code == 400
    assert write(client, "post", "github-browse", {"repository": "owner/.."}).status_code == 400
    assert client.get(reverse("github-scan")).status_code == 405
    settings.TORCHBEARER_GITHUB_CLI_ENABLED = False
    assert write(client, "post", "github-connect", {"login": "chosen"}).status_code == 503
    assert client.get(reverse("github-connection")).json()["available"] is False
    assert not service.cli.logins


def test_auto_connect_prefers_active_cli_account_and_preserves_user_choice(client, service):
    first = write(client, "post", "github-auto-connect")
    assert first.status_code == 200
    assert first.json()["account"]["login"] == "first"
    original = GitHubConnection.objects.get()
    assert write(client, "post", "github-auto-connect").status_code == 200
    assert GitHubConnection.objects.get().connection_id == original.connection_id
    service.connect("chosen")
    assert write(client, "post", "github-auto-connect").json()["account"]["login"] == "chosen"


def test_auto_connect_handles_missing_login_and_concurrent_disconnect(client, service, monkeypatch):
    monkeypatch.setattr(service.cli, "accounts", lambda: [])
    assert write(client, "post", "github-auto-connect").json()["code"] == "login_required"
    assert not GitHubConnection.objects.exists()

    def disconnected_scan():
        service.disconnect()
        return [{"login": "first", "active": True}]

    monkeypatch.setattr(service.cli, "accounts", disconnected_scan)
    assert write(client, "post", "github-auto-connect").status_code == 409
    assert not GitHubConnection.objects.exists()


def test_issue_browse_uses_same_verified_token_and_filters_pull_requests(
    client, service, monkeypatch
):
    assert write(client, "post", "github-browse").status_code == 409
    service.connect("chosen")

    def api_page(path, token, **query):
        assert token == "fixture_chosen"
        if path == "user/repos":
            assert query == {"page": 1, "per_page": 20, "sort": "full_name", "direction": "asc"}
            return [{"full_name": "team/app", "private": True}], True
        assert path == "repos/team/app/issues"
        assert query == {"page": 2, "per_page": 20, "state": "closed", "sort": "updated"}
        return [
            {"number": 31, "title": "Fix it", "body": "Steps", "private_field": "omit"},
            {"number": 32, "title": "PR", "pull_request": {}},
        ], True

    monkeypatch.setattr(service.client, "api_page", api_page, raising=False)
    assert write(client, "post", "github-browse").json() == {
        "items": [{"name": "team/app"}],
        "has_next": True,
    }
    response = write(
        client, "post", "github-browse", {"repository": "team/app", "page": 2, "state": "closed"}
    )
    assert response["Cache-Control"] == "no-store"
    assert response.json() == {
        "items": [
            {
                "repository": "team/app",
                "number": 31,
                "title": "Fix it",
                "body": "Steps",
                "assignees": [],
            }
        ],
        "has_next": True,
    }


def test_mismatch_and_failed_relink_preserve_previous_account(client, service, monkeypatch):
    service.connect("chosen")
    original = GitHubConnection.objects.get()

    def wrong_account(token):
        return {"login": "other", "account_id": 99, "name": ""}

    monkeypatch.setattr(service.client, "user", wrong_account)
    assert write(client, "post", "github-connect", {"login": "first"}).status_code == 409
    assert write(client, "post", "github-browse").status_code == 409
    assert write(client, "post", "github-verify").json()["account"]["reauthorization_required"]
    saved = GitHubConnection.objects.get()
    assert saved.account_id == 42
    assert saved.connection_id == original.connection_id


def test_verify_recovers_renamed_account_and_uses_saved_cli_locator(service, monkeypatch):
    original = service.connect("chosen")["account"]
    monkeypatch.setattr(
        service.client,
        "user",
        lambda _: {
            "login": "renamed",
            "name": "Same person",
            "account_id": 42,
        },
    )
    account = service.verify()["account"]
    assert account == {**original, "login": "renamed", "name": "Same person"}
    assert service.cli.logins == ["chosen", "chosen"]


@pytest.mark.parametrize(("failure", "code"), [("unauthorized", 200), ("unavailable", 503)])
def test_verify_distinguishes_revocation_and_temporary_failure(
    client, service, monkeypatch, failure, code
):
    service.connect("chosen")

    def fail(token):
        raise GitHubRequestError("Safe GitHub problem.", code=failure)

    monkeypatch.setattr(service.client, "user", fail)
    response = write(client, "post", "github-verify")
    assert response.status_code == code
    if code == 200:
        assert response.json()["account"]["reauthorization_required"]
    assert GitHubConnection.objects.get().account_id == 42


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("operation", ["connect", "read"])
def test_disconnect_fences_late_connection_and_read(service, operation):
    entered = threading.Event()
    released = threading.Event()
    if operation == "read":
        service.connect("chosen")

    def delayed(value):
        entered.set()
        assert released.wait(5)
        return value

    if operation == "connect":
        service.client.user = lambda _: delayed({"login": "chosen", "name": "", "account_id": 42})

    with ThreadPoolExecutor(1) as executor:
        pending = (
            executor.submit(service.connect, "chosen")
            if operation == "connect"
            else executor.submit(service.read, lambda _client, _token: delayed("old result"))
        )
        try:
            assert entered.wait(5)
            service.disconnect()
        finally:
            released.set()
        with pytest.raises(ReconnectRequired):
            pending.result(timeout=5)
    assert service.status()["account"] is None
