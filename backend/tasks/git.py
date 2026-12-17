import os
import subprocess
from pathlib import Path


def git_bytes(path, *args, timeout=30, index_file=None, noninteractive=False):
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    if index_file is not None:
        env["GIT_INDEX_FILE"] = str(index_file)
    if noninteractive:
        env.update(GIT_TERMINAL_PROMPT="0", GCM_INTERACTIVE="never")
    # The Windows desktop backend has no console and uses stdin to watch its launcher.
    options = {"creationflags": subprocess.CREATE_NO_WINDOW} if os.name == "nt" else {}
    try:
        result = subprocess.run(
            ["git", "-C", str(path), *args],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            timeout=timeout,
            env=env,
            check=False,
            **options,
        )
    except subprocess.TimeoutExpired as error:
        raise ValueError("Git took too long to respond. Try again.") from error
    except OSError as error:
        raise ValueError("Git could not complete the operation.") from error
    if result.returncode:
        raise ValueError(
            result.stderr.decode("utf-8", errors="replace").strip()[:1000]
            or "Git operation failed."
        )
    return result.stdout


def git(path, *args, **options):
    return git_bytes(path, *args, **options).decode("utf-8", errors="replace").strip()


def current_branch(path):
    # Git returns HEAD when the checkout is detached.
    ref = git_bytes(path, "rev-parse", "--symbolic-full-name", "HEAD")
    return ref.decode("utf-8", errors="replace").rstrip("\r\n").removeprefix("refs/heads/")


def local_branches(path):
    refs = git_bytes(path, "for-each-ref", "--format=%(refname:strip=2)", "refs/heads/")
    return refs.decode("utf-8", errors="replace").rstrip("\r\n").split("\n") if refs else []


def branch_commit(path, branch):
    try:
        return git(path, "show-ref", "--verify", "--hash", f"refs/heads/{branch}")
    except ValueError as error:
        raise ValueError(f'Local branch "{branch}" is unavailable in this repository.') from error


def repository_path(value):
    try:
        path = Path(value).expanduser().resolve(strict=True)
    except (OSError, ValueError) as error:
        raise ValueError("Enter an existing local Git repository path.") from error
    if not path.is_dir():
        raise ValueError("Choose a repository directory.")
    root = Path(git(path, "rev-parse", "--show-toplevel")).resolve()
    if root != path:
        raise ValueError("Choose the repository root directory.")
    git(path, "rev-parse", "--verify", "HEAD")
    return str(path)
