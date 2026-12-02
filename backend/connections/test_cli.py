import json
import subprocess

import pytest

from .cli import GitHubCLI, GitHubCLIError


@pytest.fixture
def cli(monkeypatch):
    monkeypatch.setattr("connections.cli.shutil.which", lambda name: "/fake/gh")

    def fake(*responses):
        results = iter(responses)
        calls = []

        def run(command, **kwargs):
            calls.append((command, kwargs))
            response = next(results)
            if isinstance(response, Exception):
                raise response
            return subprocess.CompletedProcess(command, 0, stdout=response)

        monkeypatch.setattr("connections.cli.subprocess.run", run)
        return calls

    return fake


VERSION = b"gh version 2.81.0 (2025-10-14)\n"


def test_scan_and_read_selected_account_skip_inherited_tokens(cli, monkeypatch):
    for key in ("GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"):
        monkeypatch.setenv(key, "fake-inherited-secret")
    monkeypatch.setenv("GH_CONFIG_DIR", "fixture-config")
    statuses = {
        "hosts": {
            "github.com": [
                {"state": "success", "login": "active", "active": True, "token": "fake-secret"},
                {"state": "success", "login": "selected", "active": False},
                {"state": "error", "login": "expired"},
            ],
            "other.example": [{"state": "success", "login": "other"}],
        }
    }
    calls = cli(VERSION, json.dumps(statuses).encode(), VERSION, b"gho_fake\r\n")
    adapter = GitHubCLI()
    assert adapter.accounts() == [
        {"login": "active", "active": True},
        {"login": "selected", "active": False},
    ]
    assert adapter.token("selected") == "gho_fake"
    assert calls[1][0] == [
        "/fake/gh",
        "auth",
        "status",
        "--hostname",
        "github.com",
        "--json",
        "hosts",
    ]
    assert calls[3][0] == [
        "/fake/gh",
        "auth",
        "token",
        "--hostname",
        "github.com",
        "--user",
        "selected",
    ]
    for _, kwargs in calls:
        assert "fake-inherited-secret" not in kwargs["env"].values()
        assert kwargs["env"]["GH_CONFIG_DIR"] == "fixture-config"
        assert kwargs["env"]["GH_PROMPT_DISABLED"] == "1"
        assert kwargs["stderr"] == subprocess.DEVNULL
        assert kwargs["timeout"] == 15


def test_missing_cli(monkeypatch):
    monkeypatch.setattr("connections.cli.shutil.which", lambda name: None)
    with pytest.raises(GitHubCLIError) as caught:
        GitHubCLI().accounts()
    assert caught.value.code == "missing_cli"


@pytest.mark.parametrize(
    ("responses", "code"),
    [
        ([b"gh version 2.80.0"], "outdated_cli"),
        ([VERSION, b"raw secret output"], "unavailable"),
        ([VERSION, subprocess.TimeoutExpired("raw secret output", 15)], "unavailable"),
    ],
)
def test_cli_errors_do_not_expose_command_output(cli, responses, code):
    cli(*responses)
    with pytest.raises(GitHubCLIError) as caught:
        GitHubCLI().accounts()
    assert caught.value.code == code
    assert "secret" not in str(caught.value)


def test_token_and_account_name_validation(cli):
    calls = cli(VERSION, b"raw secret output")
    with pytest.raises(GitHubCLIError, match="gh auth login"):
        GitHubCLI().token("--invalid")
    assert not calls
    with pytest.raises(GitHubCLIError) as caught:
        GitHubCLI().token("selected")
    assert "secret" not in str(caught.value)
