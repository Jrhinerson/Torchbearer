"""Run the project's portable static, migration, API, and frontend checks."""

import argparse
import subprocess
import sys

from common import PYTHON, require_environment, require_tools, run


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--platform-only",
        action="store_true",
        help="Run Django, API and production build checks when lint and formatting run elsewhere.",
    )
    args = parser.parse_args()
    require_environment()
    _, npm = require_tools()
    if not args.platform_only:
        run([str(PYTHON), "-m", "ruff", "check", "backend", "scripts"])
        run([str(PYTHON), "-m", "ruff", "format", "--check", "backend", "scripts"])
        run([npm, "run", "format:check", "--prefix", "frontend"])
        run([npm, "run", "lint", "--prefix", "frontend"])
    commands = [
        [str(PYTHON), "backend/manage.py", "check"],
        [str(PYTHON), "backend/manage.py", "makemigrations", "--check", "--dry-run"],
        [str(PYTHON), "backend/manage.py", "migrate", "--check"],
        [str(PYTHON), "-m", "pytest", "-q"],
        [npm, "run", "build", "--prefix", "frontend"],
    ]
    for command in commands:
        run(command)
    print("\nAll selected checks passed.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, subprocess.CalledProcessError) as error:
        print(f"Verification failed: {error}", file=sys.stderr)
        sys.exit(1)
