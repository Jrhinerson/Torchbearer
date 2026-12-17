"""Publish an approved worktree through three independently recoverable steps."""

import re
from contextlib import ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory

from connections.api import GitHubRequestError
from connections.connection import github
from connections.issues import REPOSITORY_PATTERN
from django.conf import settings
from django.core import signing
from django.db import transaction
from django.shortcuts import get_object_or_404
from projects.github import canonical_origin
from rest_framework import serializers
from rest_framework.response import Response

from .git import git
from .github_drafts import accepted_review, issue_reference
from .models import GitHubPullRequest, PullRequestDraft, PullRequestPublication, Task
from .views import LocalView
from .worker import WorkerLock
from .workflow import ACTIVE, Conflict
from .workspaces import checked_workspace, fingerprint

CONFIRMATION_SALT = "torchbearer-pull-request-publication"
SHA = re.compile(r"[0-9a-f]{40}|[0-9a-f]{64}")


def _push_url(path, repository):
    fetch = git(path, "remote", "get-url", "origin")
    push = git(path, "remote", "get-url", "--push", "--all", "origin").splitlines()
    if (
        len(push) != 1
        or canonical_origin(fetch) != repository.casefold()
        or canonical_origin(push[0]) != repository.casefold()
    ):
        raise Conflict("Configure one matching GitHub origin and push URL before publishing.")
    return push[0]


def _refs(path, remote, base, branch):
    try:
        output = git(
            path,
            "-c",
            "credential.interactive=false",
            "ls-remote",
            "--heads",
            "--",
            remote,
            f"refs/heads/{base}",
            f"refs/heads/{branch}",
            timeout=12,
            noninteractive=True,
        )
    except ValueError as error:
        raise Conflict(
            "Git could not verify the destination. Check its credentials and try again."
        ) from error
    refs = {}
    for line in output.splitlines():
        sha, separator, ref = line.partition("\t")
        if separator and SHA.fullmatch(sha):
            refs[ref] = sha
    return refs


def _inspect(task, draft, client, token, connection):
    approval = accepted_review(task)
    if not approval or draft.approval_id != approval.pk:
        raise Conflict("The completed task needs current approval evidence.")
    if task.workspace_mode != Task.WorkspaceMode.WORKTREE or task.archived_at:
        raise Conflict("Publication requires a recognized isolated task worktree.")
    if task.runs.filter(state__in=ACTIVE).exists():
        raise Conflict("Wait for active task work to finish before publishing.")
    path = checked_workspace(task)
    repository = task.project.github_repository if task.project else ""
    repository = repository or canonical_origin(git(path, "remote", "get-url", "origin"))
    if not REPOSITORY_PATTERN.fullmatch(repository):
        raise Conflict("Choose a verified GitHub repository.")
    if not draft.base or draft.base == task.branch:
        raise Conflict("Choose a base branch other than the task branch.")
    for branch in (draft.base, task.branch):
        git(path, "check-ref-format", f"refs/heads/{branch}")

    metadata = client.repository_json(f"/repos/{repository}", token)
    canonical, repository_id = metadata.get("full_name"), metadata.get("id")
    if (
        not isinstance(canonical, str)
        or canonical.casefold() != repository.casefold()
        or type(repository_id) is not int
        or repository_id <= 0
        or metadata.get("archived")
        or metadata.get("disabled")
        or (metadata.get("permissions") or {}).get("push") is not True
        or (
            task.project
            and task.project.github_repository_id
            and task.project.github_repository_id != repository_id
        )
    ):
        raise Conflict("The linked account needs write access to the verified destination.")

    remote = _push_url(path, canonical)
    journal = PullRequestPublication.objects.filter(task=task).first()
    head = git(path, "rev-parse", "HEAD")
    if not journal or head != journal.commit:
        if head != task.base_commit or fingerprint(task) != approval.review_fingerprint:
            raise Conflict("The branch or approved changes have changed. Use the manual handoff.")
    refs = _refs(path, remote, draft.base, task.branch)
    if refs.get(f"refs/heads/{draft.base}") != task.base_commit:
        raise Conflict("The target base differs from the approved base commit.")
    remote_tip = refs.get(f"refs/heads/{task.branch}")
    if remote_tip and (not journal or journal.commit != remote_tip):
        raise Conflict("This remote branch already contains other work.")
    intent = {
        "task": str(task.pk),
        "revision": task.revision,
        "draft_revision": draft.revision,
        "approval": approval.pk,
        "fingerprint": approval.review_fingerprint,
        "parent": task.base_commit,
        "repository": canonical,
        "repository_id": repository_id,
        "account_id": connection.account_id,
        "account_login": connection.login,
        "base": draft.base,
        "branch": task.branch,
        "reference": issue_reference(task, canonical, draft.close_issue),
    }
    if journal and _operation_key(journal.intent) != _operation_key(intent):
        raise Conflict("The original publication destination or approved draft changed.")
    return intent, path, remote


def _operation_key(intent):
    return {name: value for name, value in intent.items() if name != "revision"}


@transaction.atomic
def _claim(task, draft, intent):
    task.refresh_from_db()
    draft.refresh_from_db()
    if (
        task.revision != intent["revision"]
        or draft.revision != intent["draft_revision"]
        or task.archived_at
        or task.runs.filter(state__in=ACTIVE).exists()
    ):
        raise Conflict("Task work or the saved draft changed. Review the publication again.")
    journal, _ = PullRequestPublication.objects.get_or_create(
        task=task, defaults={"intent": intent}
    )
    if _operation_key(journal.intent) != _operation_key(intent):
        raise Conflict("The original publication differs from this confirmation.")
    journal.active = True
    journal.error = ""
    journal.save(update_fields=["active", "error"])
    return journal


def _tree_for_working_files(path, parent):
    with TemporaryDirectory(prefix="publication-index-", dir=settings.DATA_DIR) as directory:
        index = Path(directory) / "index"
        git(path, "read-tree", parent, index_file=index)
        git(path, "add", "-A", "--", ".", index_file=index)
        return git(path, "write-tree", index_file=index)


def _commit_approved(task, draft, path, journal):
    parent = journal.intent["parent"]
    branch = f"refs/heads/{journal.intent['branch']}"
    head = git(path, "rev-parse", "HEAD")
    if head == parent:
        if fingerprint(task) != journal.intent["fingerprint"]:
            raise Conflict("The worktree has changed since final approval.")
        if not journal.commit:
            tree = _tree_for_working_files(path, parent)
            if tree == git(path, "rev-parse", f"{parent}^{{tree}}"):
                raise Conflict("There are no approved file changes to publish.")
            previous_index = git(path, "write-tree")
            if fingerprint(task) != journal.intent["fingerprint"]:
                raise Conflict("The worktree changed while preparing the commit.")
            journal.commit = git(
                path, "commit-tree", tree, "-p", parent, "-m", draft.commit_message
            )
            journal.tree = tree
            journal.previous_index = previous_index
            journal.save(update_fields=["commit", "tree", "previous_index"])
        if fingerprint(task) != journal.intent["fingerprint"]:
            raise Conflict("The worktree changed while preparing the commit.")
        git(path, "update-ref", branch, journal.commit, parent)
    elif head != journal.commit:
        raise Conflict("The local branch changed after publication started.")

    if _tree_for_working_files(path, journal.commit) != journal.tree:
        raise Conflict("The worktree changed after the local commit. Review the current files.")
    index = git(path, "write-tree")
    if index == journal.previous_index:
        git(path, "read-tree", journal.commit)
    elif index != journal.tree:
        raise Conflict("The staging area changed after the local commit.")


def _push_approved(path, remote, journal):
    base, branch = journal.intent["base"], journal.intent["branch"]
    refs = _refs(path, remote, base, branch)
    ref = f"refs/heads/{branch}"
    if refs.get(f"refs/heads/{base}") != journal.intent["parent"]:
        raise Conflict("The target base changed before push.")
    tip = refs.get(ref)
    if tip == journal.commit:
        return
    if tip:
        raise Conflict("This remote branch already contains other work.")
    try:
        git(
            path,
            "-c",
            "credential.interactive=false",
            "push",
            "--porcelain",
            "--",
            remote,
            f"{journal.commit}:{ref}",
            timeout=30,
            noninteractive=True,
        )
    except ValueError as error:
        raise Conflict(
            "Git could not push the approved commit. Check credentials and retry."
        ) from error


def _matching_pull(pull, journal):
    head, base = pull.get("head") or {}, pull.get("base") or {}
    return (
        type(pull.get("number")) is int
        and 0 < pull["number"] <= 2**53 - 1
        and head.get("sha") == journal.commit
        and head.get("ref") == journal.intent["branch"]
        and base.get("ref") == journal.intent["base"]
        and (head.get("repo") or {}).get("id") == journal.intent["repository_id"]
        and (base.get("repo") or {}).get("id") == journal.intent["repository_id"]
    )


def _draft_pull(client, token, draft, journal, *, create=True):
    repository = journal.intent["repository"]
    head = journal.intent["branch"]
    base = journal.intent["base"]
    owner = repository.split("/", 1)[0]
    for page in range(1, 6):
        pulls, more = client.api_page(
            f"repos/{repository}/pulls",
            token,
            page=page,
            per_page=30,
            state="all",
            head=f"{owner}:{head}",
            base=base,
        )
        if not isinstance(pulls, list):
            raise Conflict("GitHub returned invalid pull request data.")
        for pull in pulls:
            if isinstance(pull, dict) and _matching_pull(pull, journal):
                return pull["number"]
        if not more:
            break
    else:
        raise Conflict("GitHub has more matching pull requests than could be reconciled.")
    if not create:
        return None
    body = "\n\n".join(filter(None, (draft.body, journal.intent["reference"])))
    pull = client.repository_post(
        f"/repos/{repository}/pulls",
        token,
        {"title": draft.title, "head": head, "base": base, "body": body, "draft": True},
    )
    if not _matching_pull(pull, journal):
        raise Conflict("GitHub did not confirm the expected pull request.")
    return pull["number"]


def _result(journal):
    return {
        "step": journal.step,
        "commit": journal.commit,
        "pushed": journal.pushed,
        "pull_number": journal.pull_number,
        "repository": journal.intent["repository"],
        "error": journal.error,
    }


def _publish(task, draft, intent, client, token, connection):
    current, path, remote = _inspect(task, draft, client, token, connection)
    if current != intent:
        raise Conflict(
            "The account, destination, or approved work changed. Review the draft again."
        )
    journal = _claim(task, draft, intent)
    try:
        if not journal.pull_number:
            github._check_current(connection)
            if not journal.pushed:
                _commit_approved(task, draft, path, journal)
                journal.step = "push"
                journal.save(update_fields=["step"])
                github._check_current(connection)
                _push_approved(path, remote, journal)
                journal.pushed, journal.step = True, "pull_request"
                journal.save(update_fields=["pushed", "step"])
            github._check_current(connection)
            refs = _refs(path, remote, intent["base"], intent["branch"])
            create = refs.get(f"refs/heads/{intent['branch']}") == journal.commit
            journal.pull_number = _draft_pull(client, token, draft, journal, create=create)
            if not journal.pull_number:
                raise Conflict("The published branch is unavailable. Check GitHub before retrying.")
            journal.step = "complete"
            journal.save(update_fields=["pull_number", "step"])
        GitHubPullRequest.objects.get_or_create(
            task=task,
            defaults={
                "repository": intent["repository"],
                "repository_id": intent["repository_id"],
                "number": journal.pull_number,
                "base": intent["base"],
                "head": intent["branch"],
                "head_sha": journal.commit,
                "state": "draft",
            },
        )
    except (Conflict, GitHubRequestError) as error:
        journal.error = str(error)[:500]
    except OSError, ValueError:
        journal.error = "Git could not finish the local operation. Review the checkout and retry."
    finally:
        journal.active = False
        journal.save(update_fields=["active", "error"])
    return _result(journal)


class GitHubPublicationView(LocalView):
    def post(self, request, pk):
        task = get_object_or_404(Task.objects.select_related("project", "repository"), pk=pk)
        draft = get_object_or_404(PullRequestDraft, task=task)
        confirmation = request.data.get("confirmation")
        if confirmation is None:
            if (
                "draft_revision" in request.data
                and draft.revision != request.data["draft_revision"]
            ):
                raise Conflict("The pull request draft changed. Reload it before publishing.")
            try:
                intent, _, _ = github.repository_query(
                    lambda client, token, connection: _inspect(
                        task, draft, client, token, connection
                    )
                )
            except (OSError, ValueError) as error:
                raise Conflict("The isolated worktree or destination is unavailable.") from error
            return Response(
                {
                    "confirmation": signing.dumps(intent, salt=CONFIRMATION_SALT),
                    "repository": intent["repository"],
                    "account": {"id": intent["account_id"], "login": intent["account_login"]},
                    "base": intent["base"],
                    "branch": intent["branch"],
                    "commit_message": draft.commit_message,
                    "title": draft.title,
                }
            )
        confirmation = serializers.CharField(max_length=4096).run_validation(confirmation)
        try:
            intent = signing.loads(confirmation, salt=CONFIRMATION_SALT, max_age=600)
        except signing.BadSignature as error:
            raise Conflict(
                "Review the publication again to confirm the current destination."
            ) from error
        if intent["task"] != str(task.pk):
            raise Conflict("This publication confirmation belongs to a different task.")
        with ExitStack() as stack:
            try:
                stack.enter_context(WorkerLock(f"publish-{task.pk}"))
            except RuntimeError as error:
                raise Conflict("This publication is already running.") from error
            try:
                result = github.repository_query(
                    lambda client, token, connection: _publish(
                        task, draft, intent, client, token, connection
                    )
                )
            except (OSError, ValueError) as error:
                raise Conflict("The isolated worktree or destination is unavailable.") from error
        return Response(result)
