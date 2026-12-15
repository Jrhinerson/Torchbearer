"""Launch an interactive, temporary Torchbearer instance with simulated providers."""

import argparse
import json
import os
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from common import ROOT
from dev import check_port, port_number

DIST = ROOT / "frontend" / "dist"
SAMPLES = {0, 1, 2, 3, 12, 13, 14, 19, 20, 21, 22, 30, 31, 32, 33}
ISSUES = [
    (
        144,
        "Add workflow export to JSON",
        "Export the selected workflow and its steps as a versioned JSON file.",
    ),
    (
        143,
        "Fix worktree cleanup warning on Windows",
        "Show the blocked path and let the user retry cleanup.",
    ),
    (
        135,
        "Fix duplicate webhook deliveries",
        "Skip webhook events that have already been delivered.",
    ),
    (
        129,
        "Keep board filters on return",
        "Restore search and agent selection when leaving a task.",
    ),
]
urlpatterns = []


class SamplePage(BaseHTTPRequestHandler):
    """Serve only the invoice fixture on an origin separate from the application."""

    def do_GET(self):
        if self.path != "/":
            self.send_error(404)
            return
        page = (ROOT / "scripts/demo_sample.html").read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(page)))
        self.end_headers()
        self.wfile.write(page)


def routes(sample_port):
    from config.urls import urlpatterns as app_routes
    from django.http import HttpResponse, JsonResponse
    from django.urls import include, path, re_path
    from django.views.static import serve

    account = "demo-user"
    index = (
        (DIST / "index.html")
        .read_text(encoding="utf-8")
        .replace(
            "<html ",
            f'<html data-demo="interactive" data-demo-sample="http://127.0.0.1:{sample_port}/" ',
            1,
        )
    )

    def github(request, endpoint=""):
        nonlocal account
        body = json.loads(request.body or b"{}")
        if endpoint == "scan/":
            return JsonResponse(
                {
                    "accounts": [
                        {"login": name, "active": name == account}
                        for name in ("demo-user", "studio")
                    ],
                    "guidance": "",
                }
            )
        if endpoint == "project-owners/":
            return JsonResponse({"owners": ["demo"]})
        if endpoint == "projects/":
            return JsonResponse(
                {"items": [{"id": "demo", "number": 1, "title": "Release roadmap"}], "next": None}
            )
        if endpoint in ("browse/", "project-issues/"):
            repository = body.get("repository") or "demo/torchbearer"
            if endpoint == "browse/" and not body.get("repository"):
                items = [{"name": "demo/torchbearer"}, {"name": "demo/ledger"}]
            else:
                items = [
                    {
                        "number": n,
                        "title": title,
                        "body": description,
                        "repository": repository,
                        "assignees": [{"login": "maya", "name": "Maya Chen", "avatar_url": ""}]
                        if n % 2
                        else [],
                    }
                    for n, title, description in ISSUES
                    if body.get("state") != "closed"
                ]
            return JsonResponse({"items": items, "has_next": False, "next": None})
        if request.method == "DELETE":
            account = ""
        elif endpoint == "connect/":
            account = body["login"]
        return JsonResponse(
            {
                "available": True,
                "unavailable_reason": "",
                "account": {
                    "id": 1,
                    "login": account,
                    "name": "Demo account",
                    "connected_at": "2026-12-01T00:00:00Z",
                    "reauthorization_required": False,
                }
                if account
                else None,
            }
        )

    def unavailable(request, **kwargs):
        return JsonResponse({"detail": "Use a sample project in the interactive demo."}, status=403)

    def projects(request):
        from projects.views import ProjectListCreateView

        return (
            ProjectListCreateView.as_view()(request)
            if request.method == "GET"
            else unavailable(request)
        )

    def repositories(request):
        from tasks.views import RepositoryListView

        return (
            RepositoryListView.as_view()(request)
            if request.method == "GET"
            else unavailable(request)
        )

    return [
        path("api/v1/connections/github/", github),
        path("api/v1/connections/github/<path:endpoint>", github),
        path("api/v1/projects/", projects),
        path("api/v1/repositories/", repositories),
        re_path(r"^api/v1/projects/(?:new|folders|github)/", unavailable),
        path(
            "api/v1/projects/clones/",
            lambda request: (
                JsonResponse([], safe=False) if request.method == "GET" else unavailable(request)
            ),
        ),
        path("", include(app_routes)),
        path("assets/<path:path>", serve, {"document_root": DIST / "assets"}),
        re_path(r"^(?!api/).*", lambda request: HttpResponse(index)),
    ]


def prepare():
    from django.test import override_settings
    from tasks.demo import seed_demo
    from tasks.git import git
    from tasks.models import Repository, Task
    from tasks.workspaces import ensure_workspace, fingerprint

    with override_settings(DEMO_MODE=True):
        seed_demo(indexes=SAMPLES)
    for repo in Repository.objects.all():
        folder = Path(repo.path)
        folder.mkdir(parents=True)
        git(folder, "init", "-b", "main")
        (folder / "README.md").write_text(f"# {repo.name}\n", encoding="utf-8")
        git(folder, "add", "README.md")
        git(
            folder,
            "-c",
            "user.name=Demo",
            "-c",
            "user.email=demo@example.com",
            "commit",
            "-m",
            "Initial sample",
        )
        git(folder, "branch", "release")
    for i, task in enumerate(Task.objects.select_related("repository")):
        if i % 3 == 1:
            task.frontier_agent = "claude"
            task.routing_mode = "frontier"
            task.runs.update(agent="claude")
        task.description = (
            f"Review the proposed change for {task.repository.name} "
            "and record the checks needed before release."
        )
        if task.title == "Choose queue backend":
            task.description = (
                "Compare SQLite and Redis for background jobs that must survive restarts."
            )
        if task.title == ISSUES[2][1]:
            task.github_repository = "demo/torchbearer"
            task.github_issue_number = 135
            task.description = ISSUES[2][2]
        task.workspace_path = ""
        task.save(
            update_fields=[
                "workspace_path",
                "frontier_agent",
                "routing_mode",
                "description",
                "github_repository",
                "github_issue_number",
            ]
        )
        if task.status == "backlog":
            continue
        folder = ensure_workspace(task)
        if task.status != "plan" and task.workflow_snapshot["execution_mode"] != "decision":
            (folder / "README.md").write_text(
                f"# {task.repository.name}\n\n## {task.title}\n\nSample change for review.\n",
                encoding="utf-8",
            )
            if task.github_issue_number == 135:
                (folder / "webhooks.py").write_text(
                    "def receive(event, inbox):\n"
                    '    """Store only the first delivery of each event."""\n'
                    "    return inbox.insert_if_absent(event.id, event.payload)\n",
                    encoding="utf-8",
                )
            else:
                (folder / "example.txt").write_text(task.title + "\n", encoding="utf-8")
        snapshot = fingerprint(task)
        task.runs.filter(state="succeeded").update(review_fingerprint=snapshot)
        task.decisions.update(review_fingerprint=snapshot)
        for run in task.runs.filter(stage="integrate", state="succeeded"):
            if task.github_issue_number == 135:
                run.result.update(
                    summary="Duplicate deliveries now leave the original event unchanged.",
                    details=(
                        "The inbox records each event ID once, even when two deliveries "
                        "arrive together. The regression checks cover retries, concurrent "
                        "deliveries and independent events."
                    ),
                )
            if run.result["tests"]:
                for step in run.result["workflow_steps"]:
                    step["test_indexes"] = [0]
                run.save(update_fields=["result"])


def simulate(stop):
    """Leave sample runs in place and process only new turns, without invoking providers."""
    from django.conf import settings
    from django.db import connections
    from django.db.models import F
    from django.utils import timezone
    from tasks.models import AgentRun, Task
    from tasks.worker import Worker
    from tasks.workspaces import ensure_workspace, fingerprint

    worker = Worker(stop=stop)
    fixtures = list(
        AgentRun.objects.filter(state__in=["running", "queued"]).values_list("id", flat=True)
    )
    AgentRun.objects.filter(state="running").update(worker_id=worker.id)
    decision = (
        Task.objects.get(title="Choose queue backend").runs.first().result["artifacts"]["decision"]
    )
    try:
        while not stop.wait(0.35):
            worker.heartbeat()
            for run in AgentRun.objects.filter(state="running", cancel_requested=True):
                worker.finish(run, "cancelled", {}, "Cancelled.", "", None)
            run = (
                AgentRun.objects.filter(state="queued")
                .exclude(pk__in=fixtures)
                .order_by("created_at")
                .first()
            )
            if not run:
                continue
            if not AgentRun.objects.filter(pk=run.id, state="queued").update(
                state="running", started_at=timezone.now(), worker_id=worker.id
            ):
                continue
            Task.objects.filter(pk=run.task_id).update(revision=F("revision") + 1)
            worker.heartbeat(run, force=True)
            try:
                task = run.task
                if not Path(task.repository.path).resolve().is_relative_to(settings.DATA_DIR):
                    raise ValueError("Select a sample repository.")
                folder = ensure_workspace(task)
                workflow = task.workflow_snapshot
                stage = run.stage
                builds = stage == "integrate" and workflow.get("execution_mode") != "decision"
                stop.wait(2)
                if builds and run.execution_settings.get("effective_sandbox") != "read-only":
                    sample = folder / "example.txt"
                    if not sample.resolve().is_relative_to(settings.DATA_DIR):
                        raise ValueError("Invalid sample workspace.")
                    sample.write_text(
                        f"{task.title}\nSimulated run {run.sequence}\n", encoding="utf-8"
                    )
                result = {
                    "summary": f"{stage.replace('_', ' ').title()} complete · {task.title}"[:500],
                    "outcome": "complete",
                    "details": (
                        "1. Reproduce the reported behavior.\n"
                        "2. Update the affected code.\n"
                        "3. Verify the result and add a regression test."
                    )
                    if stage == "plan"
                    else "Sample response for this handoff. No external agent was contacted.",
                    "tests": [
                        {
                            "command": "pytest -q",
                            "outcome": "pass",
                            "details": "Simulated · 12 passed",
                        }
                    ]
                    if builds
                    else [],
                }
                if workflow.get("result_contract") == 2:
                    result["workflow_steps"] = [
                        {
                            "step_id": step["id"],
                            "outcome": "complete",
                            "summary": "Simulated step evidence",
                            "test_indexes": [0] if builds else [],
                        }
                        for step in workflow["steps"]
                        if step["stage"] == stage
                    ]
                    result["artifacts"] = {
                        "decision": decision if stage == "integrate" and not builds else None
                    }
                worker.finish(run, "succeeded", result, "", fingerprint(task), None)
            except (ValueError, OSError) as error:
                worker.finish(run, "failed", {}, str(error), "", None)
    finally:
        connections.close_all()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=port_number, default=5178)
    port = parser.parse_args().port
    check_port(port)
    if not (DIST / "index.html").exists():
        raise SystemExit("Build the app with npm run build --prefix frontend first.")
    with (
        ThreadingHTTPServer(("127.0.0.1", 0), SamplePage) as sample,
        tempfile.TemporaryDirectory(
            prefix="torchbearer-interactive-", ignore_cleanup_errors=True
        ) as directory,
    ):
        os.environ.update(
            DJANGO_SETTINGS_MODULE="config.settings",
            TORCHBEARER_DATA_DIR=directory,
            TORCHBEARER_DEMO="0",
            TORCHBEARER_GITHUB_CLI_ENABLED="0",
            TORCHBEARER_FRONTEND_PORT=str(port),
            TORCHBEARER_BACKEND_PORT=str(port),
            CODEX_HOME=directory,
            GIT_CONFIG_GLOBAL=os.devnull,
            GIT_CONFIG_NOSYSTEM="1",
            DJANGO_DEBUG="0",
        )
        for name in ("CODEX", "CLAUDE", "PI", "ANTIGRAVITY", "OPENCODE"):
            os.environ[f"TORCHBEARER_{name}_COMMAND"] = json.dumps([sys.executable, "-c", "pass"])
            os.environ[f"TORCHBEARER_{name}_TRANSPORT"] = "legacy"
        sys.path.insert(0, str(ROOT / "backend"))
        import django
        from django.conf import settings
        from django.core.management import call_command
        from django.db import connections

        django.setup()
        settings.ROOT_URLCONF = __name__
        urlpatterns.extend(routes(sample.server_port))
        call_command("migrate", interactive=False, verbosity=0)
        prepare()
        stop = threading.Event()
        thread = threading.Thread(target=simulate, args=(stop,), daemon=True)
        threading.Thread(target=sample.serve_forever, daemon=True).start()
        thread.start()
        print(f"Interactive demo at http://127.0.0.1:{port} · Ctrl+C to stop", flush=True)
        try:
            call_command("runserver", f"127.0.0.1:{port}", use_reloader=False)
        finally:
            stop.set()
            sample.shutdown()
            thread.join(timeout=5)
            connections.close_all()


if __name__ == "__main__":
    main()
