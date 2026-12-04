"""Run the desktop service while its parent holds the stdin pipe open."""

import argparse
import json
import os
import re
import sqlite3
import sys
import threading
import traceback
from contextlib import closing
from pathlib import Path
from tempfile import NamedTemporaryFile

from django.conf import settings
from django.core.management import call_command
from django.core.wsgi import get_wsgi_application
from django.db import connections
from django.db.migrations.executor import MigrationExecutor
from waitress import create_server


def migrate():
    database = Path(settings.DATABASES["default"]["NAME"])
    if database.is_file():
        executor = MigrationExecutor(connections["default"])
        if executor.migration_plan(executor.loader.graph.leaf_nodes()):
            with NamedTemporaryFile(dir=database.parent, delete=False) as temporary:
                backup = Path(temporary.name)
            try:
                with closing(sqlite3.connect(database)) as source:
                    with closing(sqlite3.connect(backup)) as destination:
                        source.backup(destination)
                backup.replace(database.with_name("torchbearer.pre-migration.sqlite3"))
            finally:
                backup.unlink(missing_ok=True)
    call_command("migrate", interactive=False, verbosity=0)


def serve(application, preferred_port, stop):
    from config.desktop import DesktopApplication
    from projects.clone_worker import CloneWorker
    from tasks.worker import Worker

    token = sys.stdin.buffer.readline().strip()
    if not re.fullmatch(rb"[0-9a-f]{64}", token):
        raise RuntimeError("The desktop launcher did not supply a valid session key.")

    def watch_parent():
        sys.stdin.buffer.read(1)
        stop.set()

    threading.Thread(target=watch_parent, daemon=True).start()
    migrate()
    if stop.is_set():
        return 0

    wsgi = DesktopApplication(application, token)
    try:
        server = create_server(wsgi, host="127.0.0.1", port=preferred_port, asyncore_loop_timeout=1)
    except OSError:
        if not preferred_port:
            raise
        server = create_server(wsgi, host="127.0.0.1", port=0, asyncore_loop_timeout=1)
    port = int(server.effective_port)
    settings.FRONTEND_PORT = settings.BACKEND_PORT = port

    failed = threading.Event()

    def supervise(run):
        try:
            run()
        except Exception:
            traceback.print_exc()
            failed.set()
        finally:
            if not stop.is_set():
                failed.set()
                stop.set()

    workers = [
        threading.Thread(target=supervise, args=(run,), daemon=True)
        for run in (Worker(stop).run, CloneWorker(stop).run, server.run)
    ]
    for worker in workers:
        worker.start()

    try:
        print(json.dumps({"port": port}), flush=True)
        stop.wait()
    finally:
        stop.set()
        server.close()
        server.task_dispatcher.shutdown()
        for worker in workers:
            worker.join(timeout=2)
    return int(failed.is_set())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("frontend", type=Path)
    parser.add_argument("--port", type=int, choices=range(65536), metavar="PORT", default=0)
    args = parser.parse_args()
    if not (args.frontend / "index.html").is_file():
        parser.error("The built frontend is missing.")

    os.environ.update(DJANGO_SETTINGS_MODULE="config.settings", DJANGO_DEBUG="0")
    application = get_wsgi_application()

    from config.desktop import configure
    from tasks.worker import WorkerLock

    configure(args.frontend)
    with WorkerLock("desktop-runtime"):
        return serve(application, args.port, threading.Event())


if __name__ == "__main__":
    sys.exit(main())
