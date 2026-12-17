"""Run Git outside Django requests and install completed checkouts without replacing files."""

import ctypes
import os
import re
import shutil
import sys
import threading
import time
from collections import deque
from pathlib import Path
from urllib.parse import urlsplit

from django.conf import settings
from django.db import transaction
from django.utils import timezone
from tasks.processes import ProcessTree
from tasks.worker import WorkerLock

from .identity import path_key
from .models import ProjectOperation
from .services import clone_command

State = ProjectOperation.State
MARKER = "torchbearer-clone"
PROGRESS = re.compile(
    rb"(Counting|Compressing|Receiving|Resolving|Updating) [^:\r\n]+:\s+(\d{1,3})%"
)
STAGES = {
    b"Counting": "counting",
    b"Compressing": "compressing",
    b"Receiving": "receiving",
    b"Resolving": "resolving",
    b"Updating": "checking_out",
}


def install_checkout(source, target):
    # A plain POSIX rename can replace an empty user directory. Use exclusive rename.
    if os.name == "nt":
        source.rename(target)
        return
    libc = ctypes.CDLL(None, use_errno=True)
    if sys.platform.startswith("linux"):
        result = libc.renameat2(-100, os.fsencode(source), -100, os.fsencode(target), 1)
    elif sys.platform == "darwin":
        result = libc.renamex_np(os.fsencode(source), os.fsencode(target), 4)
    else:
        raise OSError("Exclusive checkout installation is unavailable.")
    if result:
        number = ctypes.get_errno()
        raise OSError(number, os.strerror(number), str(target))


def destination(operation):
    return Path(operation.project.path)


def staging_dir(operation):
    return (
        destination(operation).parent / f".torchbearer-clone-{operation.id.hex}-{operation.attempt}"
    )


def disk_identity(path):
    if path.is_symlink() or path.is_junction():
        return ""
    info = path.lstat()
    return f"{info.st_dev}:{info.st_ino}"


def marker_value(operation):
    return f"{operation.id}:{operation.attempt}"


def was_installed(operation):
    try:
        root = destination(operation)
        git_dir = root / ".git"
        marker = git_dir / MARKER
        if root.is_symlink() or root.is_junction() or git_dir.is_symlink() or marker.is_symlink():
            return False
        with marker.open(encoding="ascii") as stream:
            return stream.read(100) == marker_value(operation)
    except OSError, UnicodeError:
        return False


def cleanup(operation):
    if not operation.staging_identity:
        return
    folder = staging_dir(operation)
    try:
        if disk_identity(folder) == operation.staging_identity:
            shutil.rmtree(folder)
    except FileNotFoundError:
        pass
    except OSError:
        # A locked file can clear later. Keep the record so recovery can try again.
        return
    ProjectOperation.objects.filter(pk=operation.pk, attempt=operation.attempt).update(
        staging_identity=""
    )


def github_https_fallback(url):
    match = re.fullmatch(r"git@github\.com:([\w.-]+/[\w.-]+)", url, re.I | re.ASCII)
    if match:
        path = match[1]
    else:
        parsed = urlsplit(url)
        if parsed.scheme != "ssh" or parsed.netloc.lower() not in {
            "git@github.com",
            "git@github.com:22",
        }:
            return None
        path = parsed.path.lstrip("/")
        if not re.fullmatch(r"[\w.-]+/[\w.-]+", path, re.ASCII):
            return None
    if any(part in {".", ".."} for part in path.split("/")):
        return None
    return f"https://github.com/{path}"


def drain(stream, output, errors=False):
    pending = b""
    while chunk := stream.read1(4096):
        if not errors:
            continue
        lines = re.split(rb"[\r\n]", pending + chunk)
        pending = lines.pop()[-4096:]
        for line in lines:
            if match := PROGRESS.search(line):
                output.append((STAGES[match[1]], min(100, int(match[2]))))
            if (
                b"permission denied (publickey" in line.lower()
                or b"authentication failed" in line.lower()
            ):
                output.append(("auth_failed", None))


class CloneWorker:
    def __init__(self, stop=None, paused=None):
        if settings.DEMO_MODE:
            raise RuntimeError("Project cloning is disabled in demo mode.")
        self.stop = stop or threading.Event()
        self.paused = paused or threading.Event()

    def claim(self):
        queued = ProjectOperation.objects.filter(state=State.QUEUED)
        if self.paused.is_set() or not queued.exists():
            return None
        return self.claim_queued(queued)

    @transaction.atomic
    def claim_queued(self, queued):
        if self.paused.is_set():
            return None
        operation = queued.select_related("project").order_by("queued_at", "id").first()
        if operation:
            now = timezone.now()
            operation.state = State.RUNNING
            operation.stage = "connecting"
            operation.started_at = operation.heartbeat = operation.last_progress_at = now
            operation.save()
        return operation

    def recover(self):
        stale = ProjectOperation.objects.select_related("project").filter(state=State.RUNNING)
        for operation in stale:
            with transaction.atomic():
                if was_installed(operation):
                    operation.finish(State.SUCCEEDED)
                elif operation.cancel_requested:
                    operation.finish(State.CANCELLED)
                else:
                    operation.finish(
                        State.INTERRUPTED, "The clone worker stopped. Retry to start over."
                    )
        for operation in ProjectOperation.objects.select_related("project").exclude(
            staging_identity=""
        ):
            cleanup(operation)

    def run_git(self, operation, url, checkout):
        command, env = clone_command(url, checkout, progress=True)
        tree = ProcessTree(command, checkout.parent, env)
        output = deque(maxlen=128)
        readers = [
            threading.Thread(target=drain, args=(tree.process.stdout, output), daemon=True),
            threading.Thread(target=drain, args=(tree.process.stderr, output, True), daemon=True),
        ]
        try:
            tree.process.stdin.close()
            for reader in readers:
                reader.start()
            last_update = 0.0
            auth_failed = False
            last_progress = None
            while True:
                if self.stop.is_set():
                    return State.INTERRUPTED, False
                current = ProjectOperation.objects.get(pk=operation.pk)
                if current.cancel_requested:
                    return State.CANCELLED, False
                code = tree.process.poll()
                if code is not None:
                    for reader in readers:
                        reader.join(timeout=1)
                progress = None
                for _ in range(len(output)):
                    try:
                        stage, percent = output.popleft()
                    except IndexError:
                        break
                    if stage == "auth_failed":
                        auth_failed = True
                    else:
                        progress = stage, percent
                if progress:
                    last_progress = progress
                if time.monotonic() - last_update >= 1:
                    now = timezone.now()
                    values = {"heartbeat": now}
                    if last_progress:
                        values.update(
                            stage=last_progress[0], progress=last_progress[1], last_progress_at=now
                        )
                        last_progress = None
                    ProjectOperation.objects.filter(pk=operation.pk).update(**values)
                    last_update = time.monotonic()
                if code is not None:
                    return (State.SUCCEEDED if code == 0 else State.FAILED), auth_failed
                self.stop.wait(0.25)
        finally:
            tree.stop()
            for reader in readers:
                if reader.ident:
                    reader.join(timeout=2)
            tree.close()

    @transaction.atomic
    def finish(self, operation, state, error="", checkout=None):
        current = ProjectOperation.objects.select_related("project").get(pk=operation.pk)
        if current.cancel_requested:
            current.finish(State.CANCELLED)
            return
        if state == State.SUCCEEDED:
            target = destination(current)
            try:
                if path_key(target) != current.destination_key or current.project.removed:
                    raise OSError("Destination changed")
                marker = checkout / ".git" / MARKER
                marker.write_text(marker_value(current), encoding="ascii")
                install_checkout(checkout, target)
            except AttributeError, OSError:
                state = State.FAILED
                error = (
                    "Could not install the clone. Check that the destination is still available."
                )
        current.finish(state, error)

    def run_once(self):
        operation = self.claim()
        if not operation:
            return False
        folder = staging_dir(operation)
        checkout = folder / "checkout"
        try:
            if path_key(destination(operation)) != operation.destination_key:
                raise OSError("Destination changed")
            folder.mkdir()
            operation.staging_identity = disk_identity(folder)
            operation.save(update_fields=["staging_identity"])
            state, auth_failed = self.run_git(operation, operation.url, checkout)
            if (
                state == State.FAILED
                and auth_failed
                and (fallback := github_https_fallback(operation.url))
            ):
                if checkout.is_dir():
                    shutil.rmtree(checkout)
                ProjectOperation.objects.filter(pk=operation.pk).update(
                    stage="connecting_https", progress=None, last_progress_at=timezone.now()
                )
                state, _ = self.run_git(operation, fallback, checkout)
            error = {
                State.FAILED: "Could not clone. Check the URL and this machine’s Git credentials.",
                State.INTERRUPTED: "The clone worker stopped. Retry to start over.",
            }.get(state, "")
            self.finish(operation, state, error, checkout)
        except OSError:
            self.finish(
                operation, State.FAILED, "Could not clone. Check Git and the destination folder."
            )
        finally:
            cleanup(operation)
        return True

    def run(self, once=False):
        with WorkerLock("project-clone"):
            self.recover()
            while not self.stop.is_set():
                worked = self.run_once()
                if once:
                    break
                if not worked:
                    self.stop.wait(0.25)
