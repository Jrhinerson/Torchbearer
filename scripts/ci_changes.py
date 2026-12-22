"""Classify the entire PR diff. Unrecognized inputs require the full build."""

import os
import re
import subprocess
from pathlib import PurePosixPath

# These API modules are included by the same generic backend copy as the rest of the
# application. Keep entry points, migrations, workers and native integration on full builds.
API_MODULES = {"views.py", "serializers.py", "operations.py", "prompts.py", "routing.py"}
# Keep this list explicit. Desktop staging installs requirements.txt and uses
# common.py, but does not run the development setup or test harnesses.
TEST_INFRASTRUCTURE = {
    "backend/requirements-dev.txt",
    "backend/tasks/fixtures/fake_app_server.py",
    "frontend/playwright.config.ts",
    "frontend/playwright.ci.config.ts",
    "frontend/playwright.demo.config.ts",
    "frontend/tsconfig.test.json",
    "scripts/check.py",
    "scripts/check_launcher.py",
    "scripts/check_persistence.py",
    "scripts/setup.py",
    "scripts/test_ci_changes.py",
    "scripts/test_ci_commands.py",
    "scripts/test_server.py",
}
SCOPES = ("docs", "tests", "routine", "smoke", "package")


def path_scope(name):
    path = PurePosixPath(name)
    if (len(path.parts) == 1 and path.suffix == ".md") or name.startswith("docs/"):
        return "docs"
    # desktop/smoke.cjs runs this fixture with the bundled Python on each native target.
    if name == "backend/tasks/fixtures/fake_cli.py":
        return "smoke"
    if (
        name in TEST_INFRASTRUCTURE
        or name.startswith("frontend/tests/")
        or (name.startswith("backend/") and (path.match("test_*.py") or path.name == "conftest.py"))
    ):
        return "tests"
    if name.startswith("frontend/src/features/") and path.suffix in {".tsx", ".ts", ".css"}:
        if "browser" in path.stem.lower() or path.stem in {"TaskComposer", "Board"}:
            return "smoke"
        return "routine"
    if name.startswith("frontend/src/app/styles/") and path.suffix == ".css":
        return "smoke"
    if (
        len(path.parts) == 3
        and path.parts[0] == "backend"
        and path.parts[1] in {"projects", "tasks", "connections", "workflows"}
        and path.name in API_MODULES
    ):
        return "routine"
    return "package"


def classify(paths):
    return max(map(path_scope, paths), key=SCOPES.index, default="package")


def changed_scope(event, base, head):
    if event != "pull_request" or not all(
        re.fullmatch("[0-9a-f]{40}", sha) for sha in (base, head)
    ):
        return "package"
    # Include both ends of renames. Avoid path filters' changed-file limits and quoting issues.
    try:
        paths = subprocess.check_output(
            ["git", "diff", "--name-only", "--no-renames", "-z", f"{base}...{head}", "--"]
        )
        return classify(paths.decode("utf-8").split("\0")[:-1])
    except (OSError, subprocess.CalledProcessError, UnicodeDecodeError) as error:
        print(f"Diff unavailable ({type(error).__name__}). Running all checks.")
        return "package"


if __name__ == "__main__":
    scope = changed_scope(
        os.environ["GITHUB_EVENT_NAME"], os.environ["BASE"], os.environ["HEAD_SHA"]
    )
    print(f"Validation scope: {scope}")
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        print(f"scope={scope}", file=output)
