"""Guard the checks retained when CI splits validation across platforms."""

import json
import os
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import check
import setup
from common import ROOT


class BrowserPortTests(unittest.TestCase):
    def load_config(self, **ports):
        env = {k: v for k, v in os.environ.items() if not k.startswith("TORCHBEARER_TEST_")}
        env.update({f"TORCHBEARER_TEST_{name}_PORT": value for name, value in ports.items()})
        return subprocess.run(
            [
                "node",
                "--input-type=module",
                "-e",
                "import config from './playwright.ci.config.ts';"
                "console.log(JSON.stringify(config))",
            ],
            cwd=ROOT / "frontend",
            env=env,
            capture_output=True,
            text=True,
        )

    def test_primary_can_use_the_secondary_defaults_when_both_pairs_are_configured(self):
        result = self.load_config(
            BACKEND="18001", FRONTEND="15174", SECONDARY_BACKEND="18031", SECONDARY_FRONTEND="15194"
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        config = json.loads(result.stdout)
        servers = config["webServer"]
        self.assertEqual(servers[2]["url"], "http://127.0.0.1:18031/api/v1/health/")
        self.assertEqual(servers[3]["env"]["TORCHBEARER_BACKEND_PORT"], "18031")
        self.assertEqual(config["projects"][1]["use"]["baseURL"], "http://127.0.0.1:15194")
        self.assertTrue(all(server["reuseExistingServer"] is False for server in servers))

    def test_conflicting_and_invalid_ports_fail_during_config_load(self):
        for port, message in [
            ("18000", "TORCHBEARER_TEST_BACKEND_PORT both use port 18000"),
            ("18001", "TORCHBEARER_TEST_SECONDARY_BACKEND_PORT both use port 18001"),
            ("018000", "must be a decimal port"),
            ("0", "must be a decimal port"),
            ("65536", "must be a decimal port"),
        ]:
            with self.subTest(port=port):
                result = self.load_config(SECONDARY_FRONTEND=port)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("TORCHBEARER_TEST_SECONDARY_FRONTEND_PORT", result.stderr)
                self.assertIn(message, result.stderr)


class CommandTests(unittest.TestCase):
    def commands(self, module, *args):
        with (
            patch.object(sys, "argv", ["script", *args]),
            patch.object(module, "require_tools", return_value=("node", "npm")),
            patch.object(module, "PYTHON", Path(sys.executable)),
            patch.object(check, "require_environment"),
            patch.object(module, "run") as run,
        ):
            module.main()
        return [call.args[0][1:] for call in run.call_args_list]

    def test_only_lint_and_format_are_shared(self):
        full = self.commands(check)
        platform = self.commands(check, "--platform-only")
        self.assertEqual(
            [command for command in full if command not in platform],
            [
                ["-m", "ruff", "check", "backend", "scripts"],
                ["-m", "ruff", "format", "--check", "backend", "scripts"],
                ["run", "format:check", "--prefix", "frontend"],
                ["run", "lint", "--prefix", "frontend"],
            ],
        )
        self.assertEqual(
            platform,
            [
                ["backend/manage.py", "check"],
                ["backend/manage.py", "makemigrations", "--check", "--dry-run"],
                ["backend/manage.py", "migrate", "--check"],
                ["-m", "pytest", "-q"],
                ["run", "build", "--prefix", "frontend"],
            ],
        )

    def test_only_browser_ci_omits_the_initial_database(self):
        migrate = ["backend/manage.py", "migrate", "--noinput"]
        self.assertIn(migrate, self.commands(setup))
        self.assertIn(migrate, self.commands(setup, "--browser", "none"))
        browser = self.commands(setup, "--browser", "headless", "--skip-migrations")
        self.assertNotIn(migrate, browser)
        self.assertIn(["-m", "playwright", "install", "chromium", "--only-shell"], browser)

    def test_validation_stops_on_command_failure(self):
        with (
            patch.object(sys, "argv", ["check.py"]),
            patch.object(check, "require_environment"),
            patch.object(check, "require_tools", return_value=("node", "npm")),
            patch.object(check, "run", side_effect=subprocess.CalledProcessError(1, "lint")) as run,
            self.assertRaises(subprocess.CalledProcessError),
        ):
            check.main()
        run.assert_called_once()
