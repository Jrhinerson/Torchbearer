"""Playwright's backend: a fresh SQLite database, never the developer's data."""

import json
import os
import signal
import subprocess
import sys
import tempfile
from pathlib import Path

from common import ROOT
from dev import stop_process


def seed_browser_fixture(data_dir):
    from projects.models import Project
    from tasks.git import git
    from tasks.models import AgentRun, Repository, Task

    repository = Path(data_dir) / "browser repository"
    repository.mkdir()
    git(repository, "init", "-b", "main")
    (repository / "README.md").write_text("Browser fixture\n", encoding="utf-8")
    git(repository, "add", "README.md")
    git(
        repository,
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-m",
        "Initial",
    )
    git(repository, "branch", "browser-base")
    registered = Repository.objects.create(name="Browser fixture repository", path=str(repository))
    project = Project.objects.create(name="Browser fixture repository", path=str(repository))
    legacy = Task.objects.create(
        title="Existing task needs routing",
        repository=registered,
        project=project,
        status="plan",
        routing_mode=None,
        frontier_agent=None,
    )
    AgentRun.objects.create(
        task=legacy,
        stage="plan",
        agent="claude",
        sequence=1,
        state="interrupted",
    )
    for agent in ["codex", "claude", "pi"]:
        os.environ[f"TORCHBEARER_{agent.upper()}_COMMAND"] = json.dumps(
            [sys.executable, str(ROOT / "backend/tasks/fixtures/fake_cli.py"), agent, "browser"]
        )
    if os.environ.get("TORCHBEARER_TEST_NATIVE") == "1":
        os.environ["TORCHBEARER_CODEX_TRANSPORT"] = "session"
        os.environ["TORCHBEARER_CODEX_COMMAND"] = json.dumps(
            [
                sys.executable,
                str(ROOT / "backend/tasks/fixtures/fake_app_server.py"),
                "--fixture-interactive",
            ]
        )


def main():
    populated = os.environ.get("TORCHBEARER_TEST_POPULATED") == "1"
    with tempfile.TemporaryDirectory(prefix="torchbearer-browser-") as data_dir:
        os.environ["TORCHBEARER_DATA_DIR"] = data_dir
        os.environ["TORCHBEARER_DEMO"] = "1" if populated else "0"
        # Browser checks stub the connection API instead of using the host's GitHub CLI.
        os.environ["TORCHBEARER_GITHUB_CLI_ENABLED"] = "0"
        os.environ["DJANGO_SETTINGS_MODULE"] = "config.settings"
        sys.path.insert(0, str(ROOT / "backend"))
        import django
        from django.core.management import call_command
        from django.db import connections

        django.setup()
        backend_port = int(os.environ.get("TORCHBEARER_BACKEND_PORT", "18000"))
        call_command("migrate", interactive=False, verbosity=0)
        options = (
            {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP}
            if sys.platform == "win32"
            else {"start_new_session": True}
        )
        workers = []

        def stop(signum, frame):
            raise SystemExit(0)

        signal.signal(signal.SIGTERM, stop)
        try:
            if populated:
                call_command("seed_operations_demo")
            else:
                seed_browser_fixture(data_dir)
                for command in ("runagentworker", "runcloneworker"):
                    workers.append(
                        subprocess.Popen(
                            [sys.executable, str(ROOT / "backend/manage.py"), command],
                            cwd=ROOT,
                            stdin=subprocess.DEVNULL,
                            **options,
                        )
                    )
            call_command("runserver", f"127.0.0.1:{backend_port}", use_reloader=False)
        finally:
            for worker in reversed(workers):
                stop_process(worker)
            connections.close_all()


if __name__ == "__main__":
    main()
