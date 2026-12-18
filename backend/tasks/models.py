import uuid

from django.db import models

from .routing import FRONTIER_AGENTS, Agent, Approach, Stage, SupportStage


class Repository(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    path = models.CharField(max_length=2000, unique=True)
    name = models.CharField(max_length=255)

    class Meta:
        ordering = ["name", "path"]


class Task(models.Model):
    class Status(models.TextChoices):
        BACKLOG = "backlog", "Backlog"
        PLAN = "plan", "Plan"
        INTEGRATE = "integrate", "Integrate"
        CODE_REVIEW = "code_review", "Code Review"
        FINAL_APPROVAL = "final_approval", "Final Approval"

    class WorkspaceMode(models.TextChoices):
        WORKTREE = "worktree", "New worktree"
        LOCAL = "local", "Local checkout"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    title = models.CharField(max_length=200)
    description = models.TextField(blank=True, max_length=10000)
    github_repository = models.CharField(max_length=140, blank=True)
    github_issue_number = models.PositiveBigIntegerField(null=True, blank=True)
    github_issue_key = models.CharField(max_length=158, null=True, editable=False, unique=True)
    github_issue_id = models.PositiveBigIntegerField(null=True, editable=False, unique=True)
    github_issue_snapshot = models.JSONField(default=dict, blank=True)
    github_issue_current = models.JSONField(default=dict, blank=True)
    github_issue_version = models.CharField(max_length=64, blank=True)
    github_issue_reviewed = models.CharField(max_length=64, blank=True)
    github_refreshed_at = models.DateTimeField(null=True, blank=True)
    archived_at = models.DateTimeField(null=True, blank=True)
    work_type = models.ForeignKey(
        "workflows.WorkType", null=True, blank=True, on_delete=models.PROTECT
    )
    workflow_snapshot = models.JSONField(default=dict)
    chat_settings = models.JSONField(default=dict, blank=True)
    repository = models.ForeignKey(Repository, null=True, blank=True, on_delete=models.PROTECT)
    routing_mode = models.CharField(
        max_length=20, choices=Approach.choices, default=Approach.FRONTIER, null=True
    )
    frontier_agent = models.CharField(
        max_length=20,
        choices=[(agent, agent.label) for agent in FRONTIER_AGENTS],
        default=Agent.CODEX,
        null=True,
        blank=True,
    )
    project = models.ForeignKey(
        "projects.Project", null=True, blank=True, on_delete=models.SET_NULL, related_name="tasks"
    )
    status = models.CharField(
        max_length=20, choices=Status.choices, default=Status.BACKLOG, editable=False
    )
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    revision = models.PositiveIntegerField(default=0)
    completed_at = models.DateTimeField(null=True, blank=True)
    workspace_mode = models.CharField(
        max_length=8, choices=WorkspaceMode.choices, default=WorkspaceMode.WORKTREE
    )
    base_branch = models.CharField(max_length=1024, blank=True)
    workspace_path = models.CharField(max_length=2000, blank=True)
    branch = models.CharField(max_length=1024, blank=True)
    base_commit = models.CharField(max_length=64, blank=True)

    class Meta:
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["-created_at", "-id"], name="task_board_order"),
            models.Index(fields=["project", "-created_at", "-id"], name="task_project_board_order"),
        ]
        constraints = [
            models.CheckConstraint(
                condition=(
                    models.Q(routing_mode__isnull=True, frontier_agent__isnull=True)
                    | models.Q(
                        routing_mode="local_only",
                        routing_mode__isnull=False,
                        frontier_agent__isnull=True,
                    )
                    | models.Q(
                        routing_mode__in=["frontier", "hybrid"],
                        routing_mode__isnull=False,
                        frontier_agent__in=FRONTIER_AGENTS,
                        frontier_agent__isnull=False,
                    )
                ),
                name="valid_task_routing",
            )
        ]

    def __str__(self):
        return self.title


class AgentSession(models.Model):
    """A provider conversation scoped to one visit to a task stage."""

    task = models.ForeignKey(Task, on_delete=models.CASCADE, related_name="agent_sessions")
    stage = models.CharField(max_length=20)
    agent = models.CharField(max_length=20)
    scope_key = models.CharField(max_length=64)
    provider_ref = models.CharField(max_length=512, blank=True)


class AgentRun(models.Model):
    class State(models.TextChoices):
        QUEUED = "queued", "Queued"
        RUNNING = "running", "Running"
        SUCCEEDED = "succeeded", "Awaiting review"
        BLOCKED = "blocked", "Blocked"
        FAILED = "failed", "Failed"
        CANCELLED = "cancelled", "Cancelled"
        INTERRUPTED = "interrupted", "Interrupted"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    task = models.ForeignKey(Task, on_delete=models.CASCADE, related_name="runs")
    sequence = models.PositiveIntegerField()
    stage = models.CharField(
        max_length=20, choices=[*Stage.choices, *SupportStage.choices, ("test", "Test (legacy)")]
    )
    agent = models.CharField(max_length=20, choices=Agent.choices)
    session = models.ForeignKey(AgentSession, null=True, blank=True, on_delete=models.SET_NULL)
    state = models.CharField(max_length=20, choices=State.choices, default=State.QUEUED)
    feedback = models.TextField(blank=True)
    result = models.JSONField(default=dict)
    activity = models.JSONField(default=list)
    live_text = models.TextField(blank=True)
    usage = models.JSONField(null=True, blank=True)
    log = models.TextField(blank=True)
    error = models.TextField(blank=True)
    review_fingerprint = models.CharField(max_length=64, blank=True)
    input_fingerprint = models.CharField(max_length=64, blank=True)
    input_context = models.JSONField(default=dict)
    execution_settings = models.JSONField(default=dict, blank=True)
    cli_version = models.CharField(max_length=64, blank=True)
    worker_id = models.UUIDField(null=True, blank=True)
    workspace_key = models.CharField(max_length=4096, blank=True)
    cancel_requested = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)
    started_at = models.DateTimeField(null=True, blank=True)
    finished_at = models.DateTimeField(null=True, blank=True)

    @property
    def duration_ms(self):
        if self.started_at and self.finished_at:
            return max(0, round((self.finished_at - self.started_at).total_seconds() * 1000))
        return None

    class Meta:
        ordering = ["-sequence"]
        indexes = [
            models.Index(
                fields=["created_at", "id"],
                condition=models.Q(state="queued"),
                name="run_queued_order",
            ),
        ]
        constraints = [
            models.UniqueConstraint(fields=["task", "sequence"], name="unique_task_attempt"),
            models.UniqueConstraint(
                fields=["task"],
                condition=models.Q(state__in=["queued", "running"]),
                name="one_active_run_per_task",
            ),
            models.UniqueConstraint(
                fields=["workspace_key"],
                condition=models.Q(state="running") & ~models.Q(workspace_key=""),
                name="one_running_turn_per_workspace",
            ),
        ]


class ConversationEvent(models.Model):
    task = models.ForeignKey(Task, on_delete=models.CASCADE, related_name="conversation_events")
    run = models.ForeignKey(AgentRun, on_delete=models.CASCADE, related_name="+")
    kind = models.CharField(max_length=24)
    data = models.JSONField(default=dict)

    class Meta:
        indexes = [models.Index(fields=["task", "id"])]


class OperationsChange(models.Model):
    """A replay position for committed board updates, including task deletion."""

    task_id = models.UUIDField(null=True)
    deleted = models.BooleanField(default=False)


class BoardPosition(models.Model):
    """Index the group and ordering of each task on the Operations board."""

    task = models.OneToOneField(Task, on_delete=models.DO_NOTHING, primary_key=True)
    project_id = models.UUIDField(null=True)
    group = models.CharField(max_length=12)
    created_at = models.DateTimeField()

    class Meta:
        indexes = [
            models.Index(fields=["group", "-created_at", "-task"], name="board_group_order"),
            models.Index(
                fields=["project_id", "group", "-created_at", "-task"],
                name="board_project_group_order",
            ),
        ]


class ConversationInput(models.Model):
    class Kind(models.TextChoices):
        QUEUE = "queue", "Queue"
        STEER = "steer", "Steer"

    class State(models.TextChoices):
        PENDING = "pending", "Pending"
        SENDING = "sending", "Sending"
        SENT = "sent", "Sent"
        FAILED = "failed", "Failed"

    id = models.UUIDField(primary_key=True, editable=False)
    task = models.ForeignKey(Task, on_delete=models.CASCADE, related_name="+")
    target = models.ForeignKey(AgentRun, on_delete=models.CASCADE, related_name="+")
    kind = models.CharField(max_length=8, choices=Kind.choices)
    state = models.CharField(max_length=8, choices=State.choices, default=State.PENDING)
    text = models.TextField()
    error = models.CharField(max_length=500, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at", "id"]
        indexes = [models.Index(fields=["task", "state", "kind"])]


class ConversationRequest(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    run = models.ForeignKey(AgentRun, on_delete=models.CASCADE, related_name="+")
    kind = models.CharField(max_length=12)
    title = models.CharField(max_length=200)
    detail = models.TextField(blank=True)
    fields = models.JSONField(default=list)
    answer = models.JSONField(null=True)
    expired = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at", "id"]


class ConversationAttachment(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    task = models.ForeignKey(Task, on_delete=models.CASCADE, related_name="+")
    run = models.ForeignKey(
        AgentRun, null=True, on_delete=models.CASCADE, related_name="attachments"
    )
    queued_input = models.ForeignKey(
        ConversationInput, null=True, on_delete=models.CASCADE, related_name="attachments"
    )
    name = models.CharField(max_length=500)
    mime = models.CharField(max_length=32, blank=True)
    payload = models.BinaryField(blank=True, default=bytes)


class Decision(models.Model):
    task = models.ForeignKey(Task, on_delete=models.CASCADE, related_name="decisions")
    run = models.ForeignKey(AgentRun, null=True, on_delete=models.PROTECT)
    action = models.CharField(max_length=20)
    from_stage = models.CharField(max_length=20)
    to_stage = models.CharField(max_length=20)
    task_revision = models.PositiveIntegerField()
    feedback = models.TextField(blank=True)
    review_fingerprint = models.CharField(max_length=64, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["id"]


class PullRequestDraft(models.Model):
    task = models.OneToOneField(Task, on_delete=models.CASCADE, related_name="pull_request_draft")
    approval = models.ForeignKey(Decision, on_delete=models.CASCADE)
    revision = models.PositiveIntegerField(default=0)
    commit_message = models.CharField(max_length=200)
    title = models.CharField(max_length=200)
    body = models.TextField(max_length=16000, blank=True)
    base = models.CharField(max_length=250, blank=True)
    close_issue = models.BooleanField(default=False)


class PullRequestPublication(models.Model):
    task = models.OneToOneField(Task, on_delete=models.CASCADE, related_name="publication")
    intent = models.JSONField()
    active = models.BooleanField(default=False)
    step = models.CharField(max_length=20, default="commit")
    commit = models.CharField(max_length=64, blank=True)
    tree = models.CharField(max_length=64, blank=True)
    previous_index = models.CharField(max_length=64, blank=True)
    pushed = models.BooleanField(default=False)
    pull_number = models.PositiveBigIntegerField(null=True, blank=True)
    error = models.CharField(max_length=500, blank=True)


class GitHubPullRequest(models.Model):
    task = models.OneToOneField(Task, on_delete=models.CASCADE, related_name="github_pull")
    repository = models.CharField(max_length=140)
    repository_id = models.PositiveBigIntegerField()
    number = models.PositiveBigIntegerField()
    base = models.CharField(max_length=250)
    head = models.CharField(max_length=250)
    head_sha = models.CharField(max_length=64)
    state = models.CharField(max_length=12)
    checks = models.JSONField(default=list, blank=True)
    failed = models.BooleanField(default=False)
    version = models.CharField(max_length=64, blank=True)
    reviewed = models.CharField(max_length=64, blank=True)
    refreshed_at = models.DateTimeField(null=True, blank=True)
    cleanup_at = models.DateTimeField(null=True, blank=True)
    completed_from_merge = models.BooleanField(default=False)


class GitHubCheckFollowup(models.Model):
    pull_request = models.ForeignKey(GitHubPullRequest, on_delete=models.CASCADE)
    task = models.OneToOneField(
        Task, on_delete=models.CASCADE, related_name="github_check_followup"
    )
    head_sha = models.CharField(max_length=64)
    check_id = models.CharField(max_length=24)
    evidence = models.JSONField()

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["pull_request", "head_sha", "check_id"],
                name="one_followup_per_github_check",
            )
        ]


class WorkerStatus(models.Model):
    id = models.PositiveSmallIntegerField(primary_key=True, default=1, editable=False)
    worker_id = models.UUIDField()
    heartbeat = models.DateTimeField()
    running = models.BooleanField(default=True)
    active_run = models.ForeignKey(AgentRun, null=True, on_delete=models.SET_NULL)
