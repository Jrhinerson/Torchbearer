"""Build a disposable database and checkout for the desktop benchmark."""

import argparse
import json
import os
import sys
from pathlib import Path

from common import ROOT

TARGET = "Performance target"


def seed(path, size):
    import django
    from django.core.management import call_command
    from django.db import connections
    from django.utils import timezone

    django.setup()
    from tasks.git import git
    from tasks.models import AgentRun, Repository, Task
    from workflows.models import WorkType
    from workflows.profiles import snapshot_for

    call_command("migrate", interactive=False, verbosity=0)
    checkout = path / "repository"
    checkout.mkdir()
    git(checkout, "init", "-b", "main")
    for index in range(1024):
        (checkout / f"sample-{index:04}.txt").write_text(f"Fixture {index}\n" * 128)
    git(checkout, "add", "--all")
    git(
        checkout,
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-m",
        "Seed",
    )
    base = git(checkout, "rev-parse", "HEAD").strip()
    repository = Repository.objects.create(name="Performance checkout", path=str(checkout))
    work_type = WorkType.objects.get(pk="feature")
    snapshot = snapshot_for(work_type)
    groups = ("backlog", "plan", "final_approval")
    tasks = Task.objects.bulk_create(
        Task(
            title=f"Performance task {index:05}",
            description="Review the recorded evidence for this performance fixture. " * 8,
            repository=repository,
            work_type=work_type,
            workflow_snapshot=snapshot,
            status=groups[index % len(groups)],
            completed_at=timezone.now() if index % len(groups) == 2 else None,
        )
        for index in range(size - 1)
    )
    AgentRun.objects.bulk_create(
        AgentRun(task=task, sequence=1, stage="plan", state="failed", agent="codex")
        for task in tasks
        if task.status == "plan"
    )
    target = Task.objects.create(
        title=TARGET,
        status="plan",
        repository=repository,
        work_type=work_type,
        workflow_snapshot=snapshot,
        workspace_mode="local",
        workspace_path=str(checkout),
        branch="main",
        base_commit=base,
    )
    runs = AgentRun.objects.bulk_create(
        AgentRun(
            task=target,
            sequence=sequence,
            stage="plan",
            agent="codex",
            state="failed",
            result={"summary": f"Attempt {sequence}", "details": "Recorded evidence. " * 40},
        )
        for sequence in range(1, 501)
    )
    connections.close_all()
    print(json.dumps({"task": target.id.hex, "run": runs[-1].id.hex, "title": TARGET}))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("tasks", type=int, choices=(40, 1000, 10000))
    args = parser.parse_args()
    directory = args.directory.resolve()
    directory.mkdir()  # Refuse to write into any pre-existing data directory.
    os.environ.update(
        TORCHBEARER_DATA_DIR=str(directory),
        TORCHBEARER_DEMO="0",
        DJANGO_SETTINGS_MODULE="config.settings",
    )
    sys.path.insert(0, str(ROOT / "backend"))
    seed(directory, args.tasks)


if __name__ == "__main__":
    main()
