"""Resolve each task's checkout and verify its identity before use."""

import hashlib
import os
import stat
from pathlib import Path

from django.conf import settings
from projects.models import ProjectOperation
from rest_framework.exceptions import ValidationError

from .git import branch_commit, current_branch, git, git_bytes, repository_path
from .models import Repository, Task
from .workspace_watch import workspace_watch


def repository_for_project(project, *, register=True):
    operation = getattr(project, "clone_operation", None)
    if operation and operation.state != ProjectOperation.State.SUCCEEDED:
        return None
    try:
        path = repository_path(project.path)
    except ValueError:
        # Ordinary folders are valid project associations, even without a Git checkout.
        return None
    if register:
        return Repository.objects.get_or_create(path=path, defaults={"name": project.name})[0]
    return Repository.objects.filter(path=path).first() or Repository(path=path, name=project.name)


def validate_base_branch(repository, mode, branch):
    if not branch:
        return
    if mode == Task.WorkspaceMode.LOCAL:
        raise ValidationError({"base_branch": "A base branch applies only to a new worktree."})
    if not repository:
        raise ValidationError(
            {"base_branch": "Choose a Git repository before selecting a base branch."}
        )
    try:
        branch_commit(repository_path(repository.path), branch)
    except ValueError as error:
        raise ValidationError({"base_branch": str(error)}) from error


def workspace_root():
    return (settings.DATA_DIR / "workspaces").resolve()


def checked_workspace(task):
    path = Path(task.workspace_path).resolve()
    if task.workspace_mode == Task.WorkspaceMode.LOCAL:
        source = repository_path(task.repository.path)
        if task.workspace_path != source or path != Path(source):
            raise ValueError("The task workspace no longer matches the local checkout.")
        if current_branch(path) != task.branch:
            raise ValueError(f'Restore "{task.branch}" in the local checkout to continue.')
        return path

    expected = workspace_root() / str(task.id)
    if not task.workspace_path or path != expected or not path.is_relative_to(workspace_root()):
        raise ValueError(
            "The task workspace is missing or outside Torchbearer's workspace directory."
        )
    if Path(git(path, "rev-parse", "--show-toplevel")).resolve() != path:
        raise ValueError("The task workspace is no longer a Git worktree.")
    common = Path(git(path, "rev-parse", "--path-format=absolute", "--git-common-dir")).resolve()
    source = Path(
        git(task.repository.path, "rev-parse", "--path-format=absolute", "--git-common-dir")
    ).resolve()
    if common != source or git(path, "symbolic-ref", "--short", "HEAD") != task.branch:
        raise ValueError("The task workspace repository or branch has changed.")
    return path


def prepare_local_workspace(task):
    source = repository_path(task.repository.path)
    task.workspace_path = source
    task.branch = current_branch(source)
    task.base_commit = git(source, "rev-parse", "HEAD")


def ensure_workspace(task):
    if task.workspace_mode == Task.WorkspaceMode.LOCAL:
        if not task.workspace_path:
            prepare_local_workspace(task)
            task.save(update_fields=["workspace_path", "branch", "base_commit"])
        return checked_workspace(task)

    source = repository_path(task.repository.path)
    root = workspace_root()
    root.mkdir(parents=True, exist_ok=True)
    path = root / str(task.id)
    if not task.workspace_path:
        task.workspace_path = str(path)
        task.branch = f"torchbearer/{task.id.hex}"
        task.base_commit = (
            branch_commit(source, task.base_branch)
            if task.base_branch
            else git(source, "rev-parse", "HEAD")
        )
        task.save(update_fields=["workspace_path", "branch", "base_commit"])
    if Path(task.workspace_path).resolve() != path:
        raise ValueError("The saved workspace path does not match this task.")
    if not path.exists():
        try:
            existing = git(
                task.repository.path, "rev-parse", "--verify", f"refs/heads/{task.branch}"
            )
        except ValueError:
            existing = None
        if existing:
            if existing != task.base_commit:
                raise ValueError(
                    "The task branch already has work. Restore its worktree before retrying."
                )
            git(task.repository.path, "worktree", "add", str(path), task.branch)
        else:
            git(
                task.repository.path,
                "worktree",
                "add",
                "--no-track",
                "-b",
                task.branch,
                str(path),
                task.base_commit,
            )
    return checked_workspace(task)


def _files(path):
    records = git_bytes(path, "ls-files", "--cached", "--others", "--exclude-standard", "-z")
    return sorted(set(record for record in records.split(b"\0") if record))


def _fingerprint_input(path):
    head = git_bytes(path, "rev-parse", "HEAD")
    staged = git_bytes(
        path, "diff", "--no-ext-diff", "--no-textconv", "--cached", "--binary", "HEAD", "--"
    )
    return head, staged, _files(path)


def _hash_workspace(path, head, staged, names):
    digest = hashlib.sha256()
    digest.update(head)
    digest.update(staged)
    for name in names:
        digest.update(b"\0path\0" + name + b"\0")
        file = path / os.fsdecode(name)
        if file.is_symlink():
            digest.update(b"link\0" + os.fsencode(os.readlink(file)))
        elif file.is_file():
            digest.update(b"file\0" + str(file.stat().st_mode).encode() + b"\0")
            with file.open("rb") as stream:
                for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                    digest.update(chunk)
        elif file.is_dir():
            # Gitlinks and nested repositories are not safe to review as a single file.
            raise ValueError(
                "Submodules and nested repositories in task worktrees are not supported yet."
            )
        else:
            digest.update(b"deleted\0")
    return digest.hexdigest()


def _watchable_files(path, names):
    # A hard link or a path through a junction can change through an alias outside our watch.
    parents = set()
    for name in names:
        relative = Path(os.fsdecode(name))
        parents.update(relative.parents)
        try:
            info = (path / relative).lstat()
        except FileNotFoundError:
            continue
        except OSError:
            return False
        if stat.S_ISREG(info.st_mode) and info.st_nlink != 1:
            return False
        if getattr(info, "st_reparse_tag", 0) and not stat.S_ISLNK(info.st_mode):
            return False
    return not any(
        (path / parent).is_symlink() or (path / parent).is_junction() for parent in parents
    )


def fingerprint(task, *, reuse=False):
    path = checked_workspace(task)
    if not reuse or os.name != "nt":
        return _hash_workspace(path, *_fingerprint_input(path))

    watch = workspace_watch(path)
    with watch.lock:
        root = path.stat()
        head, staged, names = _fingerprint_input(path)
        key = (
            root.st_dev,
            root.st_ino,
            head,
            hashlib.sha256(staged).digest(),
            hashlib.sha256(b"\0".join(names)).digest(),
        )
        if cached := watch.get(key):
            return cached
        watch.reset()
        value = _hash_workspace(path, head, staged, names)
        if watch.handle is not None and _watchable_files(path, names):
            # Starting a fresh watch after the initial Git reads can straddle a change.
            # Cache only a result from the same checkout state observed under the watch.
            if _fingerprint_input(path) == (head, staged, names):
                watch.verified(key, value)
        return value


def changes(task):
    path = checked_workspace(task)
    limit = 64000
    diff = git(path, "diff", "--no-ext-diff", "--no-textconv", task.base_commit, "--")
    for name in git_bytes(path, "ls-files", "--others", "--exclude-standard", "-z").split(b"\0"):
        if not name:
            continue
        file = path / os.fsdecode(name)
        diff += f"\nNew file: {os.fsdecode(name)}\n"
        if file.is_file() and not file.is_symlink():
            with file.open("rb") as stream:
                diff += stream.read(limit).decode("utf-8", errors="replace")
        if len(diff) > limit:
            break
    return {"diff": diff[:limit], "truncated": len(diff) > limit, "fingerprint": fingerprint(task)}
