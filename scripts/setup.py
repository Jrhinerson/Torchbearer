"""Install locked dependencies and apply migrations without replacing local data."""

import argparse
import subprocess
import sys
import venv

from common import PYTHON, ROOT, require_tools, run


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--browser",
        choices=("full", "headless", "none"),
        default="full",
        help="Select which Chromium binaries to install (default: full).",
    )
    parser.add_argument(
        "--skip-migrations",
        action="store_true",
        help="For browser CI only. Each test server migrates its own temporary database.",
    )
    args = parser.parse_args()
    browser = args.browser
    _, npm = require_tools()
    if not PYTHON.is_file():
        print("Creating the project Python environment...", flush=True)
        venv.EnvBuilder(with_pip=True).create(ROOT / ".venv")
    run([str(PYTHON), "-m", "pip", "install", "-r", "backend/requirements-dev.txt"])
    if browser != "none":
        install_browser = [str(PYTHON), "-m", "playwright", "install", "chromium"]
        if browser == "headless":
            install_browser.append("--only-shell")
        run(install_browser)
    run([npm, "ci", "--prefix", "frontend"])
    if not args.skip_migrations:
        run([str(PYTHON), "backend/manage.py", "migrate", "--noinput"])
    print("\nSetup complete. Start Torchbearer with: python scripts/dev.py", flush=True)


if __name__ == "__main__":
    try:
        main()
    except (OSError, subprocess.CalledProcessError) as error:
        print(f"Setup failed: {error}", file=sys.stderr)
        sys.exit(1)
