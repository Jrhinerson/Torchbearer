"""Run the desktop service while its parent holds the stdin pipe open."""

import argparse
import json
import os
import re
import socket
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
from waitress import create_server, wasyncore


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


def create_listener(preferred_port):
    listener = socket.socket()
    try:
        if os.name == "nt":
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        else:
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            listener.bind(("127.0.0.1", preferred_port))
        except OSError:
            if not preferred_port:
                raise
            listener.bind(("127.0.0.1", 0))
    except OSError:
        listener.close()
        raise
    return listener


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

    paused = threading.Event()
    workers = [
        threading.Thread(target=supervise, args=(run,), daemon=True)
        for run in (Worker(stop, paused).run, CloneWorker(stop, paused).run)
    ]

    channels = {}
    with create_listener(preferred_port) as listener:
        port = listener.getsockname()[1]
        settings.FRONTEND_PORT = settings.BACKEND_PORT = port
        server = create_server(
            DesktopApplication(application, token, paused),
            map=channels,
            sockets=[listener],
            # Four requests can stream. Keep four slots available for normal actions.
            threads=8,
        )
        for worker in workers:
            worker.start()
        try:
            print(json.dumps({"port": port}), flush=True)
            # Poll and close the sockets on the same thread. Windows select fails if a
            # different thread closes a socket while it is waiting.
            while not stop.is_set():
                wasyncore.loop(timeout=0.25, count=1, map=channels)
        finally:
            stop.set()
            server.task_dispatcher.shutdown()
            wasyncore.close_all(map=channels)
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
