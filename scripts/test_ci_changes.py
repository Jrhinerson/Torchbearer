"""Exercise the shared application and desktop validation policy and Git diff."""

import subprocess
import unittest
from unittest.mock import patch

from ci_changes import changed_scope, classify


class ChangesTests(unittest.TestCase):
    def test_expense_follows_the_broadest_change(self):
        cases = {
            "docs": ["README.md", "docs/plans/feature.md"],
            "tests": [
                "frontend/tests/e2e/board.spec.ts",
                "backend/tasks/test_worker.py",
                "backend/tasks/conftest.py",
                "backend/tasks/fixtures/fake_app_server.py",
                "backend/requirements-dev.txt",
                "frontend/playwright.config.ts",
                "frontend/playwright.ci.config.ts",
                "frontend/playwright.demo.config.ts",
                "frontend/tsconfig.test.json",
                "scripts/check.py",
                "scripts/check_launcher.py",
                "scripts/check_persistence.py",
                "scripts/setup.py",
                "scripts/test_ci_commands.py",
                "scripts/test_ci_changes.py",
                "scripts/test_server.py",
            ],
            "routine": ["frontend/src/features/tasks/ChatSettings.tsx", "backend/tasks/views.py"],
            "smoke": [
                "backend/tasks/fixtures/fake_cli.py",
                "frontend/src/features/tasks/Board.tsx",
                "frontend/src/app/styles/base.css",
            ],
            "package": [
                ".github/workflows/ci.yml",
                ".github/workflows/desktop.yml",
                "backend/tasks/migrations/0001_initial.py",
                "backend/tasks/fixtures/unknown.py",
                "backend/tasks/worker.py",
                "backend/desktop.py",
                "backend/config/settings.py",
                "backend/requirements.txt",
                "backend/requirements.in",
                "frontend/src/app/AppUpdates.tsx",
                "frontend/package-lock.json",
                "frontend/tsconfig.app.json",
                "frontend/tsconfig.node.json",
                "frontend/vite.config.ts",
                "desktop/main.cjs",
                "desktop/smoke.cjs",
                "desktop/release-assets.cjs",
                "scripts/build_desktop.py",
                "scripts/ci_changes.py",
                "scripts/common.py",
                "scripts/test_unknown.py",
                "unknown",
            ],
        }
        mixed = []
        for scope, paths in cases.items():
            for path in paths:
                with self.subTest(path=path):
                    self.assertEqual(classify([path]), scope)
            mixed.extend(paths)
            self.assertEqual(classify(mixed), scope)
            self.assertEqual(classify(reversed(mixed)), scope)

    def test_test_infrastructure_cannot_hide_runtime_changes(self):
        fixtures = ["backend/tasks/fixtures/fake_app_server.py", "frontend/tsconfig.test.json"]
        self.assertEqual(classify(fixtures), "tests")
        self.assertEqual(classify([*fixtures, "backend/tasks/fixtures/fake_cli.py"]), "smoke")
        self.assertEqual(classify([*fixtures, "frontend/tsconfig.app.json"]), "package")
        self.assertEqual(
            classify(["backend/requirements-dev.txt", "backend/requirements.txt"]), "package"
        )
        self.assertEqual(
            classify(["frontend/src/features/tasks/Board.tsx", "frontend/playwright.ci.config.ts"]),
            "smoke",
        )

    def test_retargeting_the_same_head_uses_the_new_base(self):
        old_base, new_base, head = "a" * 40, "b" * 40, "c" * 40
        with patch(
            "subprocess.check_output",
            side_effect=[b"README.md\0", b"desktop/main.cjs\0README.md\0"],
        ) as diff:
            self.assertEqual(changed_scope("pull_request", old_base, head), "docs")
            self.assertIn(f"{old_base}...{head}", diff.call_args.args[0])
            self.assertEqual(changed_scope("pull_request", new_base, head), "package")
            self.assertIn(f"{new_base}...{head}", diff.call_args.args[0])

    def test_only_pull_requests_use_the_diff(self):
        with patch("subprocess.check_output") as diff:
            for event in ("push", "workflow_dispatch"):
                self.assertEqual(changed_scope(event, "a" * 40, "b" * 40), "package")
            diff.assert_not_called()

    def test_incomplete_changes_require_packages(self):
        self.assertEqual(classify([]), "package")
        self.assertEqual(changed_scope("pull_request", "", "b" * 40), "package")
        with patch("subprocess.check_output", side_effect=subprocess.CalledProcessError(1, "git")):
            self.assertEqual(changed_scope("pull_request", "a" * 40, "b" * 40), "package")

    def test_deleted_or_renamed_sensitive_file_beyond_first_page(self):
        paths = b"docs/one\ntwo.md\0" * 301 + b"desktop/main.cjs\0docs/main.md\0"
        base, head = "a" * 40, "b" * 40
        with patch("subprocess.check_output", return_value=paths) as diff:
            self.assertEqual(changed_scope("pull_request", base, head), "package")
            args = diff.call_args.args[0]
            self.assertIn("--no-renames", args)
            self.assertIn("-z", args)
            self.assertIn(f"{base}...{head}", args)
