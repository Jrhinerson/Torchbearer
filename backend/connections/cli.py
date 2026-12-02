"""Read saved GitHub.com accounts through the host's GitHub CLI."""

import json
import os
import re
import shutil
import subprocess

from .api import LOGIN_PATTERN

HOST = "github.com"
MIN_VERSION = (2, 81, 0)
VERSION_PATTERN = re.compile(rb"^gh version (\d{1,4})\.(\d{1,4})\.(\d{1,4})\b")
TOKEN_PATTERN = re.compile(rb"[A-Za-z0-9_]{1,4096}")
ENV_OVERRIDES = {
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GH_ENTERPRISE_TOKEN",
    "GITHUB_ENTERPRISE_TOKEN",
    "GH_HOST",
    "GH_DEBUG",
    "GH_FORCE_TTY",
}
LOGIN_HELP = "Run gh auth login --hostname github.com on the machine running Torchbearer."


class GitHubCLIError(Exception):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def _unavailable():
    return GitHubCLIError("unavailable", "Could not check GitHub CLI. Try again in a moment.")


class GitHubCLI:
    def _run(self, executable, *args):
        env = {key: value for key, value in os.environ.items() if key.upper() not in ENV_OVERRIDES}
        env.update(GH_PROMPT_DISABLED="1", GH_NO_UPDATE_NOTIFIER="1", NO_COLOR="1")
        try:
            return subprocess.run(
                [executable, *args],
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                timeout=15,
                check=False,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            )
        except OSError, subprocess.TimeoutExpired:
            raise _unavailable() from None

    def _executable(self):
        executable = shutil.which("gh.exe" if os.name == "nt" else "gh")
        if not executable:
            raise GitHubCLIError(
                "missing_cli",
                "Install GitHub CLI 2.81.0 or later on the machine running Torchbearer.",
            )
        version = self._run(executable, "--version")
        match = VERSION_PATTERN.match(version.stdout)
        if version.returncode or not match:
            raise _unavailable()
        if tuple(map(int, match.groups())) < MIN_VERSION:
            raise GitHubCLIError("outdated_cli", "Update GitHub CLI to version 2.81.0 or later.")
        return executable

    def accounts(self):
        executable = self._executable()
        result = self._run(executable, "auth", "status", "--hostname", HOST, "--json", "hosts")
        if result.returncode or len(result.stdout) > 1024 * 1024:
            raise _unavailable()
        try:
            hosts = json.loads(result.stdout)["hosts"]
            entries = hosts.get(HOST, [])
            if not isinstance(entries, list) or any(not isinstance(row, dict) for row in entries):
                raise ValueError
        except KeyError, TypeError, ValueError, AttributeError:
            raise _unavailable() from None
        accounts = [
            {"login": row["login"], "active": row.get("active") is True}
            for row in entries
            if row.get("state") == "success"
            and isinstance(row.get("login"), str)
            and LOGIN_PATTERN.fullmatch(row["login"])
        ]
        if not accounts and any(row.get("state") == "timeout" for row in entries):
            raise _unavailable()
        return accounts

    def token(self, login):
        if not LOGIN_PATTERN.fullmatch(login):
            raise GitHubCLIError("login_required", LOGIN_HELP)
        executable = self._executable()
        result = self._run(executable, "auth", "token", "--hostname", HOST, "--user", login)
        if result.returncode:
            raise GitHubCLIError("login_required", LOGIN_HELP)
        token = result.stdout.rstrip(b"\r\n")
        if not TOKEN_PATTERN.fullmatch(token):
            raise _unavailable()
        return token.decode("ascii")
