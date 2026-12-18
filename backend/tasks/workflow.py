"""Human actions own task transitions; adapters only report execution results."""

from django.db import transaction
from django.db.models import F
from django.shortcuts import get_object_or_404
from django.utils import timezone
from projects.identity import path_key
from projects.models import Project
from projects.readiness import MESSAGES, project_readiness
from rest_framework.exceptions import APIException, ValidationError
from workflows.profiles import snapshot_for, workflow_snapshot

from .adapters import RunnerFailure, validate_result
from .chat_settings import settings_snapshot, validate_chat_settings
from .cli import resolve_command
from .git import branch_commit, repository_path
from .models import AgentRun, Decision, PullRequestPublication, Repository, Task
from .routing import NEXT_STAGE, Agent, Approach, agent_for, validate_routing
from .workspaces import fingerprint as workspace_fingerprint
from .workspaces import prepare_local_workspace, repository_for_project, validate_base_branch

ACTIVE = [AgentRun.State.QUEUED, AgentRun.State.RUNNING]


class Conflict(APIException):
    status_code = 409
    default_detail = "The task changed. Refresh and review it again."


def validate_review(task, run, fingerprint):
    if (
        run.state != AgentRun.State.SUCCEEDED
        or run.result.get("outcome") != "complete"
        or not run.review_fingerprint
        or fingerprint != run.review_fingerprint
    ):
        raise Conflict("Review the latest successful result before approving.")
    if run.stage == "integrate":
        try:
            validate_result(run.result, "integrate", workflow_snapshot(task))
        except RunnerFailure as error:
            raise Conflict(str(error)) from error
    try:
        current = workspace_fingerprint(task)
    except (OSError, ValueError) as error:
        raise Conflict(str(error)) from error
    if current != run.review_fingerprint:
        raise Conflict(
            "Workspace changes made this review stale. Request a new run before approving."
        )


def available_agent(task, stage):
    from .provider_turns import session_enabled

    try:
        agent = agent_for(task, stage)
        available = resolve_command(agent)
    except ValueError as error:
        raise Conflict(str(error)) from error
    if not available and not (agent == Agent.CLAUDE and session_enabled(agent)):
        raise Conflict(f"{Agent(agent).label} is not installed on PATH.")
    return agent


def resolve_checkout_settings(task, settings):
    validate_checkout = bool({"project", "workspace_mode", "base_branch"} & settings.keys())
    if "project" in settings:
        project = settings["project"]
        if project and not Project.objects.active().filter(pk=project.pk).exists():
            raise ValidationError({"project_id": "Choose an active project."})
        settings["repository"] = (
            repository_for_project(project, register=False) if project else None
        )
        if not project or project.pk != task.project_id:
            settings.setdefault("workspace_mode", Task.WorkspaceMode.WORKTREE)
            settings.setdefault("base_branch", "")
    elif "repository" in settings:
        repository = settings["repository"]
        settings["project"] = (
            Project.objects.active().filter(path_key=path_key(repository.path)).first()
            if repository
            else None
        )

    repository = settings.get("repository", task.repository)
    if "repository" in settings and (repository.pk if repository else None) != task.repository_id:
        settings.setdefault("base_branch", "")
    if not validate_checkout:
        return

    mode = settings.get("workspace_mode", task.workspace_mode)
    if settings.get("workspace_mode") == Task.WorkspaceMode.LOCAL:
        settings.setdefault("base_branch", "")
    branch = settings.get("base_branch", task.base_branch)
    if (
        repository is None
        and "repository" not in settings
        and (branch or mode == Task.WorkspaceMode.LOCAL)
    ):
        project = Project.objects.active().filter(pk=task.project_id).first()
        if project:
            repository = repository_for_project(project, register=False)
            if repository:
                settings["repository"] = repository
    validate_base_branch(repository, mode, branch)
    if mode == Task.WorkspaceMode.LOCAL:
        if not repository:
            raise ValidationError(
                {"workspace_mode": "Choose a Git repository for a local checkout."}
            )
        try:
            repository_path(repository.path)
        except ValueError as error:
            raise ValidationError({"workspace_mode": str(error)}) from error


def task_at_revision(task_id, revision):
    task = get_object_or_404(
        Task.objects.select_related("repository", "project__clone_operation"), pk=task_id
    )
    if task.revision != revision:
        raise Conflict()
    return task


def claim_revision(task):
    if not Task.objects.filter(pk=task.pk, revision=task.revision).update(
        revision=F("revision") + 1
    ):
        raise Conflict()
    task.revision += 1


def project_version(project):
    if project is None:
        return None
    operation = getattr(project, "clone_operation", None)
    return project.revision, project.path, operation.state if operation else None


def check_project_version(project, expected):
    if project is not None:
        current = Project.objects.select_related("clone_operation").filter(pk=project.pk).first()
        if project_version(current) != expected:
            raise Conflict()


def update_settings(task_id, *, revision, **settings):
    task = task_at_revision(task_id, revision)
    project = settings.get("project", task.project)
    version = project_version(project)
    if "chat_stage" in settings:
        stage = settings["chat_stage"]
        if task.routing_mode is None:
            raise Conflict("Choose task routing before changing chat settings.")
        if task.runs.filter(state__in=ACTIVE).exists() or (task.completed_at and stage != "retro"):
            raise Conflict(
                "Wait for active work or open a retrospective before changing chat settings."
            )
        value = validate_chat_settings(
            settings["chat_settings"], agent_for(task, stage), stage, workflow_snapshot(task)
        )
        task.chat_settings = {**task.chat_settings}
        if value:
            task.chat_settings[stage] = value
        else:
            task.chat_settings.pop(stage, None)
        with transaction.atomic():
            claim_revision(task)
            task.save(update_fields=["chat_settings", "updated_at"])
        return task
    if task.completed_at or task.runs.filter(state__in=ACTIVE).exists():
        raise Conflict("Cancel or wait for active work before updating task settings.")
    refresh_workflow = settings.pop("refresh_workflow", False)
    if "work_type" in settings or refresh_workflow:
        if task.status != "backlog" or task.runs.exists():
            raise Conflict("The workflow is locked after agent work starts.")
        work_type = settings.get("work_type", task.work_type)
        if not work_type:
            raise ValidationError("Choose a work type before refreshing its workflow.")
        settings["workflow_snapshot"] = snapshot_for(work_type)
    routing_fields = {"routing_mode", "frontier_agent"}
    routing = bool(routing_fields & settings.keys())
    if (task.status != "backlog" or task.runs.exists()) and (
        not routing or task.routing_mode is not None or settings.keys() - routing_fields
    ):
        raise Conflict("Task details are locked after agent work starts.")
    if routing:
        mode = settings.get("routing_mode", task.routing_mode)
        frontier = settings.get(
            "frontier_agent",
            None if mode == Approach.LOCAL else task.frontier_agent or Agent.CODEX,
        )
        try:
            validate_routing(mode, frontier)
        except ValueError as error:
            raise ValidationError({"routing_mode": str(error)}) from error
        settings.update(routing_mode=mode, frontier_agent=frontier)
    if {"project", "repository", "workspace_mode", "base_branch"} & settings.keys():
        resolve_checkout_settings(task, settings)
    with transaction.atomic():
        claim_revision(task)
        check_project_version(project, version)
        repository = settings.get("repository")
        if repository and repository._state.adding:
            settings["repository"], _ = Repository.objects.get_or_create(
                path=repository.path, defaults={"name": repository.name}
            )
        for field, value in settings.items():
            setattr(task, field, value)
        task.save(update_fields=[*settings, "updated_at"])
    return task


def act(
    task_id,
    *,
    action,
    revision,
    run_id=None,
    fingerprint="",
    feedback="",
    queued_input=None,
    attachments=(),
    github_context=None,
):
    task = task_at_revision(task_id, revision)
    if task.archived_at:
        raise Conflict("This task is archived.")
    project = task.project
    version = project_version(project)
    if task.completed_at and action != "retro":
        raise Conflict("This task is already approved.")
    if task.routing_mode is None:
        raise Conflict("Choose a routing approach before continuing this task.")
    run = task.runs.first()
    if run and run.state in ACTIVE:
        raise Conflict("Cancel or wait for the active run first.")
    if (
        action != "start"
        and not (action == "refine" and not run)
        and (not run or str(run.id) != str(run_id))
    ):
        raise Conflict("Choose the latest run before continuing.")
    previous = task.status
    if action == "refine":
        if previous != "backlog":
            raise Conflict("Refinement is available only in Backlog.")
        target = previous
    elif action == "retro":
        if not task.completed_at:
            raise Conflict("A retrospective is available after final approval.")
        accepted = task.decisions.filter(action="final_approve").select_related("run").last()
        if not accepted or not accepted.run or accepted.run.stage != "code_review":
            raise Conflict("This task needs an accepted Code Review before a retrospective.")
        if (
            accepted.run.state != "succeeded"
            or accepted.run.result.get("outcome") != "complete"
            or not accepted.review_fingerprint
            or accepted.review_fingerprint != accepted.run.review_fingerprint
        ):
            raise Conflict("The accepted review evidence is unavailable or has changed.")
        target = previous
    elif action == "start":
        if previous != Task.Status.BACKLOG or (run and run.stage != "refine"):
            raise Conflict("Only a backlog task can start planning.")
        if run:
            validate_review(task, run, run.review_fingerprint)
        target = "plan"
    elif action == "plan_message":
        if previous != "plan" or run.stage != "plan":
            raise Conflict("Planning messages can only be sent in Plan.")
        feedback = feedback.strip()
        if not feedback:
            raise Conflict("Write a message for your planning agent.")
        target = "plan"
    elif action in {"retry", "retry_checks", "revise"}:
        if previous not in NEXT_STAGE or run.stage != previous:
            raise Conflict("This step cannot be rerun here.")
        if action in {"retry", "retry_checks"} and run.state == AgentRun.State.SUCCEEDED:
            raise Conflict("Use Request Revision to replace a successful result.")
        if action == "revise" and not feedback.strip():
            raise Conflict("Describe the requested revision.")
        target = previous
    elif action == "send_back":
        if previous not in {"integrate", "code_review", "final_approval"} or not feedback.strip():
            raise Conflict("Describe the changes needed before sending this task back.")
        target = "plan" if previous == "integrate" else "integrate"
    elif action in {"approve", "final_approve"}:
        validate_review(task, run, fingerprint)
        if action == "final_approve":
            if previous != "final_approval" or run.stage != "code_review":
                raise Conflict("Final approval follows a successful Code Review result.")
            task.completed_at = timezone.now()
            target = previous
        else:
            if previous not in NEXT_STAGE or run.stage != previous:
                raise Conflict("This result does not belong to the current step.")
            target = NEXT_STAGE[previous]
    else:
        raise Conflict("Unknown workflow action.")
    agent = None
    new_repository = None
    workspace_fields = []
    baseline = ""
    execution_stage = action if action in {"refine", "retro"} else target
    if action in {"refine", "retro"} or (target in NEXT_STAGE and not task.completed_at):
        if not run and previous == "backlog" and project:
            readiness = project_readiness(project)
            if readiness != "ready":
                raise Conflict(MESSAGES[readiness])
            if not task.repository:
                new_repository = Repository(path=project.path, name=project.name)
                task.repository = new_repository
        if not task.repository:
            raise Conflict("Choose a repository before starting agent work.")
        agent = available_agent(task, execution_stage)
        try:
            if not task.workspace_path:
                if task.workspace_mode == Task.WorkspaceMode.LOCAL:
                    prepare_local_workspace(task)
                    workspace_fields = ["workspace_path", "branch", "base_commit"]
                elif task.base_branch:
                    branch_commit(task.repository.path, task.base_branch)
            baseline = workspace_fingerprint(task) if task.workspace_path else ""
        except (OSError, ValueError) as error:
            raise Conflict(str(error)) from error
        execution_settings = settings_snapshot(task, execution_stage, agent)
        if action == "retry_checks":
            execution_settings["effective_sandbox"] = "read-only"

    with transaction.atomic():
        if PullRequestPublication.objects.filter(task_id=task_id, active=True).exists():
            raise Conflict("Wait for the active pull request publication.")
        if queued_input:
            from .models import ConversationInput

            delivered = ConversationInput.objects.filter(
                pk=queued_input, task_id=task_id, kind="queue", state="pending", text=feedback
            ).update(state="sent")
            if not delivered:
                raise Conflict("This follow-up was edited or removed.")
        claim_revision(task)
        check_project_version(project, version)
        if new_repository:
            task.repository, _ = Repository.objects.get_or_create(
                path=new_repository.path, defaults={"name": new_repository.name}
            )
        Decision.objects.create(
            task=task,
            run=run,
            action=action,
            from_stage=previous,
            to_stage=target,
            task_revision=task.revision,
            feedback=feedback,
            review_fingerprint=run.review_fingerprint if run else "",
        )
        task.status = target
        task.save(
            update_fields=["status", "completed_at", "repository", "updated_at", *workspace_fields]
        )
        if agent:
            from .conversation_attachments import bind_attachments
            from .models import ConversationAttachment

            created = AgentRun.objects.create(
                task=task,
                sequence=(run.sequence + 1 if run else 1),
                stage=execution_stage,
                input_context={
                    "workflow": workflow_snapshot(task),
                    "result_contract": workflow_snapshot(task).get("result_contract", 1),
                    **({"github_update_reference": github_context} if github_context else {}),
                },
                agent=agent,
                execution_settings=execution_settings,
                feedback=feedback,
                input_fingerprint=baseline,
            )
            bind_attachments(task_id, attachments, run=created)
            if queued_input:
                ConversationAttachment.objects.filter(
                    task_id=task_id, queued_input_id=queued_input
                ).update(queued_input=None, run=created)
            if action in {"retry", "retry_checks"} and run:
                ConversationAttachment.objects.bulk_create(
                    [
                        ConversationAttachment(
                            task_id=task_id,
                            run=created,
                            name=item.name,
                            mime=item.mime,
                            payload=item.payload,
                        )
                        for item in run.attachments.all()
                    ]
                )
    return task


@transaction.atomic
def cancel(task_id, run_id):
    Task.objects.filter(pk=task_id).update(revision=F("revision") + 1)
    run = get_object_or_404(AgentRun, pk=run_id, task_id=task_id)
    if run.state == AgentRun.State.QUEUED:
        run.state = AgentRun.State.CANCELLED
        run.finished_at = timezone.now()
    elif run.state != AgentRun.State.RUNNING:
        raise Conflict("This run has already finished.")
    run.cancel_requested = True
    run.save(update_fields=["state", "finished_at", "cancel_requested"])
    Decision.objects.create(
        task=run.task,
        run=run,
        action="cancel",
        from_stage=run.task.status,
        to_stage=run.task.status,
        task_revision=run.task.revision,
    )
    return run.task
