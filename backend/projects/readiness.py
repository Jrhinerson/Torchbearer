import os
import shutil
import stat
from pathlib import Path

from tasks.git import git

from .models import ProjectOperation

MESSAGES = {
    "folder": "Choose a committed Git checkout before starting agent work.",
    "uncommitted": "Make the first Git commit before starting agent work.",
    "missing": "The project folder is missing.",
    "inaccessible": "The project folder cannot be read.",
    "git_unavailable": "Install Git on the machine running Torchbearer.",
    "cloning": "Wait for the project clone to finish.",
    "clone_failed": "Retry the project clone before starting agent work.",
}


def project_readiness(project):
    operation = getattr(project, "clone_operation", None)
    if operation:
        if operation.state in (ProjectOperation.State.QUEUED, ProjectOperation.State.RUNNING):
            return "cloning"
        if operation.state != ProjectOperation.State.SUCCEEDED:
            return "clone_failed"
    folder = Path(project.path)
    try:
        if not stat.S_ISDIR(folder.stat().st_mode):
            return "missing"
        with os.scandir(folder):
            pass
    except FileNotFoundError:
        return "missing"
    except OSError:
        return "inaccessible"
    if not ((folder / ".git").is_file() or (folder / ".git").is_dir()):
        return "folder"
    if not shutil.which("git"):
        return "git_unavailable"
    try:
        root = Path(git(folder, "rev-parse", "--show-toplevel", timeout=3)).resolve()
        if root != folder.resolve():
            return "folder"
    except OSError, ValueError:
        return "inaccessible"
    try:
        git(folder, "rev-parse", "--verify", "HEAD", timeout=3)
    except ValueError:
        return "uncommitted"
    return "ready"
