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
from demo_github import REPOSITORIES, DemoGitHub, repo_name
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


def routes(sample_port, provider):
    from config.urls import urlpatterns as app_routes
    from connections.issues import issue_summary, parse_issue_url
    from connections.models import GitHubConnection
    from django.http import HttpResponse, JsonResponse
    from django.urls import include, path, re_path
    from django.views.static import serve

    index = (
        (DIST / "index.html")
        .read_text(encoding="utf-8")
        .replace('data-palette="neutral"', 'data-palette="ocean" data-dark-palette="ocean"', 1)
        .replace(
            "<html ",
            f'<html data-demo="interactive" data-demo-sample="http://127.0.0.1:{sample_port}/" ',
            1,
        )
    )

    def github(request, endpoint=""):
        from connections.api import GitHubRequestError
        from tasks.models import Task

        connection = GitHubConnection.objects.first()
        account = connection.login if connection else ""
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
        if endpoint == "health/":
            return JsonResponse(
                {
                    key: {"status": "available", "detail": "Verified in the fictional demo."}
                    for key in ("repositories", "projects", "pull_requests", "checks", "git")
                }
            )
        if endpoint == "demo-expire/" and request.method == "POST":
            provider.expired = True
            return JsonResponse({"expired": True})
        if endpoint in ("browse/", "project-issues/", "issue/"):
            if provider.expired or not connection:
                return JsonResponse(
                    {"detail": "Reconnect the fictional GitHub account."}, status=409
                )
            repository = body.get("repository") or "demo/torchbearer"
            if endpoint == "issue/":
                source = parse_issue_url(body.get("url", ""))
                try:
                    return (
                        JsonResponse(issue_summary(source[0], provider.issue(*source)))
                        if source
                        else JsonResponse(
                            {"detail": "Paste a fictional GitHub issue URL."}, status=400
                        )
                    )
                except GitHubRequestError as error:
                    return JsonResponse({"detail": str(error)}, status=400)
            if endpoint == "browse/" and not body.get("repository"):
                items = [{"name": "demo/torchbearer"}, {"name": "demo/ledger"}]
            else:
                chosen = str(body.get("query", "")).casefold()
                issue_state = body.get("state", "open")
                items = [
                    issue_summary(source, item)
                    for n in provider.issues
                    if (
                        source := "demo/ledger"
                        if endpoint == "project-issues/" and not body.get("repository") and n == 143
                        else repository
                    )
                    in REPOSITORIES
                    and (item := provider.issue(source, n))["state"] == issue_state
                    and chosen in item["title"].casefold()
                    and (
                        not body.get("label")
                        or any(label["name"] == body["label"] for label in item["labels"])
                    )
                ]
            return JsonResponse({"items": items, "has_next": False, "next": None})
        if request.method == "DELETE":
            GitHubConnection.objects.all().delete()
            account = ""
        elif endpoint in {"connect/", "auto-connect/", "verify/"}:
            account = body.get("login") or account or "demo-user"
            if account not in {"demo-user", "studio"}:
                return JsonResponse({"detail": "Choose a fictional GitHub account."}, status=400)
            provider.expired = False
            connection, _ = GitHubConnection.objects.update_or_create(
                pk=1,
                defaults={
                    "login": account,
                    "cli_login": account,
                    "account_id": 1 if account == "demo-user" else 2,
                },
            )
        return JsonResponse(
            {
                "available": True,
                "unavailable_reason": "",
                "account": {
                    "id": connection.account_id,
                    "login": account,
                    "name": "Demo account",
                    "avatar_url": "",
                    "connected_at": "2026-12-01T00:00:00Z",
                    "reauthorization_required": provider.expired,
                }
                if account
                else None,
                "last_successful_refresh": Task.objects.order_by("-github_refreshed_at")
                .values_list("github_refreshed_at", flat=True)
                .first(),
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


def prepare(provider):
    from datetime import timedelta

    from django.test import override_settings
    from django.utils import timezone
    from projects.models import Project
    from tasks.demo import seed_demo
    from tasks.git import git
    from tasks.models import GitHubPullRequest, Repository, Task
    from tasks.workspaces import ensure_workspace, fingerprint

    with override_settings(DEMO_MODE=True):
        seed_demo(indexes=SAMPLES)
    remotes = provider.data_dir / "github-remotes"
    remotes.mkdir()
    for repo in Repository.objects.all():
        name = repo_name(repo.name)
        remote_id = REPOSITORIES[name]
        folder = Path(repo.path)
        folder.mkdir(parents=True)
        git(folder, "init", "-b", "main")
        git(folder, "config", "user.name", "Demo")
        git(folder, "config", "user.email", "demo@example.invalid")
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
        bare = remotes / f"{remote_id}.git"
        bare.mkdir()
        git(bare, "init", "--bare", "-b", "main")
        git(folder, "push", str(bare), "main")
        git(folder, "remote", "add", "origin", f"https://github.com/{name}.git")
        git(folder, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
        Project.objects.filter(path=repo.path).update(
            github_repository=name,
            github_repository_id=remote_id,
            github_base_branch="main",
            github_project_node="demo" if repo.name == "Torchbearer" else "",
            github_branch_pattern="torchbearer/{issue}-{slug}",
        )
    now = timezone.now()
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
        if task.title == "Clarify large-export timeout policy":
            task.description = "Decide when a slow CSV export should continue in the background."
            task.github_repository = "demo/harbor"
            task.github_issue_number = 196
        if task.title == ISSUES[2][1]:
            task.github_repository = "demo/torchbearer"
            task.github_issue_number = 135
            task.description = ISSUES[2][2]
        if task.github_issue_number:
            task.github_issue_key = f"{task.github_repository}#{task.github_issue_number}"
            task.github_issue_id = provider.issue(task.github_repository, task.github_issue_number)[
                "id"
            ]
            task.github_issue_snapshot = {
                "title": task.title,
                "body": task.description,
                "state": "open",
            }
        task.workspace_path = ""
        task.save(
            update_fields=[
                "workspace_path",
                "frontier_agent",
                "routing_mode",
                "description",
                "github_repository",
                "github_issue_number",
                "github_issue_key",
                "github_issue_id",
                "github_issue_snapshot",
            ]
        )
        stamp = now - timedelta(minutes=2 + i)
        Task.objects.filter(pk=task.pk).update(created_at=stamp, updated_at=stamp)
        task.runs.update(created_at=stamp)
        task.runs.exclude(started_at=None).update(started_at=stamp)
        task.runs.exclude(finished_at=None).update(finished_at=stamp)
        if task.completed_at:
            Task.objects.filter(pk=task.pk).update(completed_at=stamp)
        if task.status == "backlog":
            continue
        folder = ensure_workspace(task)
        if task.status != "plan" and task.workflow_snapshot["execution_mode"] != "decision":
            if task.github_issue_number == 135:
                (folder / "webhooks.py").write_text(
                    "def receive(event, inbox):\n"
                    '    """Store only the first delivery of each event."""\n'
                    "    return inbox.insert_if_absent(event.id, event.payload)\n",
                    encoding="utf-8",
                )
                (folder / "test_webhooks.py").write_text(
                    "def test_duplicate_event_is_ignored(inbox, event):\n"
                    "    assert inbox.insert_if_absent(event.id, event.payload)\n"
                    "    assert not inbox.insert_if_absent(event.id, event.payload)\n",
                    encoding="utf-8",
                )
            else:
                (folder / "README.md").write_text(
                    f"# {task.repository.name}\n\n## {task.title}\n\nSample change for review.\n",
                    encoding="utf-8",
                )
                (folder / "example.txt").write_text(task.title + "\n", encoding="utf-8")
        latest = task.runs.first()
        if task.title == "Harden Redis reconnects":
            latest.activity = [
                {
                    "id": "read",
                    "label": "Read Redis configuration",
                    "target": "src/config.py",
                    "status": "complete",
                    "started_at": stamp.isoformat(),
                    "duration_ms": 210,
                },
                {
                    "id": "edit",
                    "label": "Updated reconnect backoff",
                    "target": "src/cache/client.py",
                    "status": "complete",
                    "started_at": (stamp + timedelta(seconds=15)).isoformat(),
                    "duration_ms": 760,
                },
                {
                    "id": "test",
                    "label": "Running integration tests",
                    "target": "pytest tests/cache -q",
                    "status": "running",
                    "started_at": (now - timedelta(seconds=25)).isoformat(),
                    "duration_ms": None,
                },
            ]
            latest.save(update_fields=["activity"])
        if task.title == "Clarify large-export timeout policy":
            latest.result.update(
                summary="What should happen after 60 seconds?",
                details=(
                    "Large CSV exports can take up to three minutes.\n\n"
                    "- **Recommended:** Continue in the background and notify the user.\n"
                    "- Extend the timeout to four minutes.\n"
                    "- Cancel the export and suggest a shorter date range."
                ),
            )
            latest.save(update_fields=["result"])
        if task.title == "Resolve concurrent invoice updates":
            latest.result["tests"] = [
                {
                    "command": "pytest tests/test_invoices.py::test_rejects_stale_update",
                    "outcome": "fail",
                    "details": (
                        "tests/test_invoices.py:84\n"
                        "Two requests wrote to the same invoice.\n"
                        "Expected: 409 Conflict\nReceived: 200 OK"
                    ),
                },
                {
                    "command": "pytest tests/test_invoices.py -k totals",
                    "outcome": "pass",
                    "details": "11 passed (simulated)",
                },
            ]
            latest.error = "The second request overwrote a newer invoice version."
            latest.sequence += 1
            latest.save(update_fields=["result", "error", "sequence"])
            latest.pk = None
            latest.sequence -= 1
            latest.save(force_insert=True)
            task.runs.filter(pk=latest.pk).update(finished_at=stamp - timedelta(minutes=31))
        snapshot = fingerprint(task)
        task.runs.filter(state="succeeded").update(review_fingerprint=snapshot)
        task.decisions.update(review_fingerprint=snapshot)
        for run in task.runs.filter(stage="integrate", state="succeeded"):
            if task.github_issue_number == 135:
                run.result.update(
                    summary="Duplicate deliveries now leave the original event unchanged.",
                    tests=[
                        *run.result["tests"],
                        {
                            "command": "ruff check webhooks.py",
                            "outcome": "pass",
                            "details": "No issues (simulated)",
                        },
                        {
                            "command": "pytest tests/test_delivery.py -q",
                            "outcome": "pass",
                            "details": "4 passed (simulated)",
                        },
                    ],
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
        if task.title in {"Fix mobile dialog overflow", "Restore CSV date formatting"}:
            merged = task.title == "Restore CSV date formatting"
            name = repo_name(task.repository.name)
            number = 141 if merged else 152
            head = git(folder, "rev-parse", "HEAD")
            provider.add_pull(name, number, task.branch, head, merged=merged)
            GitHubPullRequest.objects.create(
                task=task,
                repository=name,
                repository_id=REPOSITORIES[name],
                number=number,
                base="main",
                head=task.branch,
                head_sha=head,
                state="open" if merged else "draft",
            )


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
            TORCHBEARER_CONCURRENT_TASKS="1",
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
        from connections.connection import github
        from connections.models import GitHubConnection
        from tasks import github_publication

        provider = DemoGitHub(ISSUES, Path(directory).resolve())
        github.repository_query = provider.repository_query
        github_publication._push_url = provider.remote
        settings.ROOT_URLCONF = __name__
        urlpatterns.extend(routes(sample.server_port, provider))
        call_command("migrate", interactive=False, verbosity=0)
        GitHubConnection.objects.create(account_id=1, login="demo-user", cli_login="demo-user")
        prepare(provider)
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
