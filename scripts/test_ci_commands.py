"""Guard the checks retained when CI splits validation across platforms."""

import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import check
import setup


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
