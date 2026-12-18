"""Link one named GitHub CLI account and verify its identity on every read."""

import threading
import uuid

from django.conf import settings
from django.db import transaction
from rest_framework.exceptions import APIException

from .api import GitHubClient, GitHubRequestError
from .cli import LOGIN_HELP, GitHubCLI, GitHubCLIError
from .models import GitHubConnection

RECONNECT = "Connect or reconnect GitHub in Settings to continue."
DISABLED = "GitHub CLI connections are disabled in this instance."


class GitHubError(APIException):
    status_code = 503

    def __init__(self, message, code="unavailable"):
        super().__init__({"detail": message, "code": code})


class ReconnectRequired(APIException):
    status_code = 409
    default_detail = RECONNECT


def connection_state():
    return GitHubConnection.objects.filter(pk=1).first()


def connection_id(connection):
    return connection.connection_id if connection else None


def enabled():
    return settings.TORCHBEARER_GITHUB_CLI_ENABLED and not settings.DEMO_MODE


class GitHubService:
    def __init__(self, *, cli=None, client=None):
        self.cli = cli if cli is not None else GitHubCLI()
        self.client = client if client is not None else GitHubClient()
        self.lock = threading.Lock()
        # Fence a disconnect that takes place while there is still no database row.
        self.revision = 0

    def status(self, *, reconnect=False):
        saved = connection_state()
        account = None
        if saved:
            account = {
                "id": saved.account_id,
                "login": saved.login,
                "name": saved.name,
                "connected_at": saved.connected_at,
                "reauthorization_required": reconnect or not saved.cli_login,
            }
        status = {
            "available": enabled(),
            "unavailable_reason": "" if enabled() else DISABLED,
            "account": account,
        }
        if saved:
            from tasks.models import Task

            status["last_successful_refresh"] = (
                Task.objects.order_by("-github_refreshed_at")
                .values_list("github_refreshed_at", flat=True)
                .first()
            )
        return status

    def scan(self):
        self._require_enabled()
        try:
            accounts = self.cli.accounts()
        except GitHubCLIError as error:
            raise GitHubError(str(error), error.code) from None
        return {"accounts": accounts, "guidance": "" if accounts else LOGIN_HELP}

    @staticmethod
    def _require_enabled():
        if not enabled():
            raise GitHubError(DISABLED, "disabled")

    @staticmethod
    def _check_current(snapshot):
        if connection_id(connection_state()) != connection_id(snapshot):
            raise ReconnectRequired(
                "The GitHub connection changed. Reopen the picker and try again."
            )

    @staticmethod
    def _request_error(error):
        if error.code == "unauthorized":
            return ReconnectRequired(f"The GitHub CLI login is no longer valid. {LOGIN_HELP}")
        if error.code == "rate_limited":
            return GitHubError(
                "GitHub rate limit reached. Wait a moment and try again.", error.code
            )
        return GitHubError(str(error), error.code or "unavailable")

    def _credential(self, login):
        try:
            token = self.cli.token(login)
            return token, self.client.user(token)
        except GitHubCLIError as error:
            if error.code == "login_required":
                raise ReconnectRequired(str(error)) from None
            raise GitHubError(str(error), error.code) from None
        except GitHubRequestError as error:
            raise self._request_error(error) from None

    def auto_connect(self):
        self._require_enabled()
        with self.lock:
            saved = connection_state()
            revision = self.revision
        if saved and saved.cli_login:
            return self.verify()
        accounts = self.scan()["accounts"]
        if not accounts:
            raise GitHubError(LOGIN_HELP, "login_required")
        selected = next((account for account in accounts if account["active"]), accounts[0])
        try:
            return self.connect(selected["login"], expected_revision=revision)
        except ReconnectRequired:
            current = connection_state()
            if current and current.cli_login:
                return self.verify()
            raise

    def connect(self, login, *, expected_revision=None):
        self._require_enabled()
        with self.lock:
            if expected_revision is not None and self.revision != expected_revision:
                raise ReconnectRequired(
                    "The GitHub connection changed. Reload Settings to continue."
                )
            snapshot = connection_state()
            revision = self.revision
        _, account = self._credential(login)
        if account["login"].casefold() != login.casefold():
            raise ReconnectRequired("The GitHub CLI account changed. Rescan and choose it again.")
        with self.lock, transaction.atomic():
            if self.revision != revision:
                raise ReconnectRequired("The GitHub connection changed. Rescan and try again.")
            self._check_current(snapshot)
            GitHubConnection.objects.update_or_create(
                pk=1,
                defaults={
                    **account,
                    "cli_login": login,
                    "connection_id": uuid.uuid4(),
                },
            )
            self.revision += 1
            return self.status()

    def disconnect(self):
        with self.lock, transaction.atomic():
            GitHubConnection.objects.filter(pk=1).delete()
            self.revision += 1
            return self.status()

    def _verified(self, snapshot):
        self._require_enabled()
        if not snapshot or not snapshot.cli_login:
            raise ReconnectRequired()
        token, account = self._credential(snapshot.cli_login)
        self._check_current(snapshot)
        if account["account_id"] != snapshot.account_id:
            raise ReconnectRequired("The GitHub CLI identity changed. Relink GitHub in Settings.")
        return token, account

    def verify(self):
        snapshot = connection_state()
        if not snapshot or not snapshot.cli_login:
            return self.status()
        try:
            _, account = self._verified(snapshot)
        except ReconnectRequired:
            self._check_current(snapshot)
            return self.status(reconnect=True)
        with transaction.atomic():
            self._check_current(snapshot)
            GitHubConnection.objects.filter(pk=1).update(
                login=account["login"], name=account["name"]
            )
            return self.status()

    def read(self, operation):
        return self.repository_query(lambda client, token, _snapshot: operation(client, token))

    def repository_query(self, operation):
        snapshot = connection_state()
        token, _ = self._verified(snapshot)
        try:
            result = operation(self.client, token, snapshot)
        except GitHubRequestError as error:
            self._check_current(snapshot)
            raise self._request_error(error) from None
        self._check_current(snapshot)
        return result


github = GitHubService()
