"""GitHub App device authorization and refresh."""

import re
import time
from dataclasses import asdict, dataclass, field

from .api import GitHubClient, GitHubRequestError, secret_string

VERIFICATION_URL = "https://github.com/login/device"
DEVICE_URL = "https://github.com/login/device/code"
TOKEN_URL = "https://github.com/login/oauth/access_token"


def positive_seconds(value):
    if isinstance(value, bool) or not isinstance(value, int) or not 0 < value <= 31536000:
        raise GitHubRequestError("GitHub returned an invalid response. Please try again.")
    return value


@dataclass(frozen=True)
class Tokens:
    access_token: str = field(repr=False)
    refresh_token: str | None = field(default=None, repr=False)
    expires_at: float | None = None
    refresh_expires_at: float | None = None

    @classmethod
    def from_response(cls, data, now):
        try:
            if data.get("token_type", "").lower() != "bearer":
                raise ValueError
            access = secret_string(data["access_token"])
            refresh = secret_string(data["refresh_token"]) if data.get("refresh_token") else None
            expires = now + positive_seconds(data["expires_in"]) if "expires_in" in data else None
            refresh_expires = (
                now + positive_seconds(data["refresh_token_expires_in"])
                if refresh and "refresh_token_expires_in" in data
                else None
            )
            if expires is not None and refresh is None:
                raise ValueError
            return cls(access, refresh, expires, refresh_expires)
        except (KeyError, TypeError, ValueError, AttributeError) as error:
            raise GitHubRequestError(
                "GitHub returned invalid credentials. Connect again."
            ) from error

    def to_dict(self):
        return asdict(self)


@dataclass(frozen=True)
class DeviceCode:
    device_code: str = field(repr=False)
    user_code: str
    expires_in: int
    interval: int


@dataclass(frozen=True)
class PollResult:
    tokens: Tokens | None = field(default=None, repr=False)
    error: str = ""
    interval: int = 0


class GitHubOAuthClient(GitHubClient):
    repository_access_message = (
        "GitHub could not grant access to this repository. Check the app installation."
    )
    list_access_message = (
        "GitHub could not open this list. Check the app's repository access "
        "and Issues read permission."
    )

    def __init__(self, client_id, *, opener=None, clock=time.time):
        super().__init__(opener=opener)
        self.client_id = client_id
        self.clock = clock

    def request_device_code(self):
        data = self._json(DEVICE_URL, form={"client_id": self.client_id, "scope": "offline_access"})
        if data.get("error"):
            raise GitHubRequestError(
                "GitHub sign-in is not configured correctly. Contact the app publisher.",
                code="configuration",
            )
        try:
            if data["verification_uri"] != VERIFICATION_URL or not re.fullmatch(
                r"[A-Z0-9]{4}-[A-Z0-9]{4}", data["user_code"]
            ):
                raise ValueError
            return DeviceCode(
                secret_string(data["device_code"]),
                data["user_code"],
                min(900, positive_seconds(data["expires_in"])),
                positive_seconds(data["interval"]),
            )
        except KeyError, TypeError, ValueError:
            raise GitHubRequestError(
                "GitHub returned an invalid sign-in code. Try again."
            ) from None

    def poll_tokens(self, device_code):
        data = self._json(
            TOKEN_URL,
            form={
                "client_id": self.client_id,
                "device_code": device_code,
                "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
            },
        )
        if error := data.get("error"):
            if not isinstance(error, str) or error not in {
                "authorization_pending",
                "slow_down",
                "access_denied",
                "expired_token",
                "token_expired",
                "incorrect_device_code",
                "bad_verification_code",
            }:
                raise GitHubRequestError(
                    "GitHub sign-in could not be completed. Try again.", code="authorization_failed"
                )
            return PollResult(
                error=error,
                interval=positive_seconds(data["interval"]) if "interval" in data else 0,
            )
        return PollResult(tokens=Tokens.from_response(data, self.clock()))

    def refresh_tokens(self, refresh_token):
        data = self._json(
            TOKEN_URL,
            form={
                "client_id": self.client_id,
                "grant_type": "refresh_token",
                "refresh_token": secret_string(refresh_token),
            },
        )
        if data.get("error"):
            raise GitHubRequestError(
                "GitHub authorization has expired. Connect again.", code="reauthorization_required"
            )
        return Tokens.from_response(data, self.clock())
