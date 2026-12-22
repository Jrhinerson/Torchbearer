# Application foundation

Torchbearer runs on one developer's computer. React presents the task backlog, Django owns validation and stored state, and SQLite persists data on the local filesystem.

## Boundaries

- `frontend/src/app/`: application shell, theme-color synchronization, and layered shared styling. See the [styling system](styling.md) for font, token, and control conventions.
- `frontend/src/features/tasks/`: Operations board, selected flow/conversation/changes workspace, evidence inspector, and task-specific API operations.
- `frontend/src/features/projects/`: searchable project selection, local-folder browser, cloning and project management inside task creation.
- `frontend/src/features/settings/`: account Connections, GitHub browser authorization handoff, and pending-login polling.
- `frontend/src/features/workflows/`: searchable work-type assignments and a lazy-loaded DAG viewer/editor with node requirements, ordered steps, and revision conflict recovery.
- `frontend/src/lib/api.ts`: same-origin requests and useful HTTP/connection errors.
- `backend/config/`: local settings, routing, health, and CSRF bootstrap.
- `backend/tasks/`: task models, serializers, views, migrations, and API tests.
- `backend/projects/`: stored projects, local directory and Git operations, serializers, views, migrations and API tests.
- `backend/connections/`: local GitHub CLI account discovery, verified account identity, repository/Projects browsing, and connection APIs.
- `backend/workflows/`: workflow definitions, bounded DAG validation, revision-checked graph and assignment saves, and catalogue migrations.
- `scripts/`: setup, process management, verification, and isolated test services.

During development, Vite serves `http://127.0.0.1:5173` and forwards `/api/` to Django at `127.0.0.1:8000`. Both bind to loopback. Frontend code uses relative API URLs so a later desktop wrapper can reuse the interface and local service boundary.

The Operations board derives Backlog, Active, Needs you, and Done from persisted tasks, attempts, and worker status without changing execution-stage identifiers. A shared backend projection supplies cards, filtered counts, and agent activity. New Task retains its native modal and draft retention, adding work-type selection and workflow preview. Frontier uses the selected frontier agent (Codex by default) throughout the workflow. Local Only uses Pi. Explicit stage preferences take precedence, and each queued attempt records its agent. Routing and workflow snapshots lock at the first agent action.

Selecting a started task opens an embedded workspace with Flow, Conversation, Changes, and an evidence inspector. Focus mode expands the same mounted native dialog and conversation, preserving drafts. Flow renders procedure steps, human gates, planned paths, and recorded rework. Procedure completion comes from result evidence. Historical evidence stays inspectable, while approvals require the current revision, latest run, valid result, and workspace fingerprint.

Operations loads 24 cards per column and keeps counts for the full filtered board. SQLite maintains indexed card positions in the transaction that changes a task or attempt. The workspace sidebar loads counts and agent availability without requesting cards. A bounded SQLite journal notifies the UI when task, run, project, or worker changes commit. With a valid cursor, the board requests the current order and counts along with only new or changed cards. A replay gap or a change affecting the whole board returns a fresh snapshot. Migrations that rebuild tables watched by `0026_operations_changes` or `0028_board_position` must restore their triggers.

The Activity view combines persisted queued, started, finished, and human decision events in a bounded SQL union. Signed cursors encode a snapshot cutoff and a total ordering of timestamp, event kind, and source ID. Search/project filters match the board, and selecting an activity event opens its task and source attempt. Independent workspaces can run concurrently.

Task cards contain task context and workflow actions. An editable Backlog task opens the same native dialog as New Task, prefilled with the saved details. Saving applies the edits at the revision opened by the user. Dismissing the dialog returns keyboard focus to the task title. Started tasks open the task workspace, where inactive legacy tasks can set their initial routing.

Each card has an independent expand/collapse button with `aria-expanded` and `aria-controls`. Cards start collapsed, retaining the title, project, workflow, current stage, attention reason, agent, and expected route. Descriptions, routing details, actions, footer, and errors expand on demand. Hidden details remain mounted to retain pending state. Expansion survives polling and group transitions; a page reload collapses cards again. On phones, Operations moves navigation above the content and stacks board groups vertically. The inspector stacks below the flow on narrower screens.

## API contract

Selected flow requests support `ETag` / `If-None-Match` and return 304 without
loading and serializing full history when unchanged. The token covers task revision,
project/snapshot metadata, the latest attempt state, bounded latest log content,
and worker availability. Heartbeat timestamps do not invalidate it. History-changing
services must increment the task revision; historical attempts remain immutable.
The client retains evidence and drafts across 304 responses and retries failed polls. The workspace requests 24 recent attempts, uses a sequence cursor for older attempts, and can fetch historical attempts directly by ID. The server caches settled attempts, decisions, graph evidence, and usage totals by task revision. A client that sends its current history token receives only the latest attempt on a live refresh. API clients can still request the full flow and run history.

`GET /api/v1/tasks/<uuid>/workspace/?fingerprint=1` checks current workspace validity
without constructing a diff. These checks continue on settled-task polls, including
when flow data is unchanged, so external edits still disable approval. Full previews
load when Conversation or Changes is opened and are reused only while the fingerprint
matches. On supported local Windows checkouts, directory watches cover the worktree and
Git metadata. Quiet display checks reuse the verified fingerprint without starting Git
and periodically repeat exact verification. Other checkouts receive full checks. The
action service independently computes the full fingerprint at approval time.

The inspector uses recorded action descriptors for retry, support-stage recovery,
and cancellation. It displays source error/details and focuses the existing composer
for answers or revisions. Historical attempts do not expose current mutation controls.

The populated Playwright fixture seeds 40 fictional tasks into a separate temporary
database. Its test server sets `TORCHBEARER_DEMO=1` to verify that middleware rejects
API mutations and that workspace previews show synthetic evidence.

| Method | Path | Behavior |
| --- | --- | --- |
| GET | `/api/v1/health/` | Service health, independent of task data. |
| GET | `/api/v1/operations/` | Consistent filtered task projection, counts, agent activity, worker status, and observation time. |
| GET | `/api/v1/operations/activity/` | Filtered lifecycle and human-decision events with signed cursor pagination. |
| GET | `/api/v1/tasks/<uuid>/flow/` | Task snapshot, procedure/gate nodes, paths, source attempts, decisions, and action descriptors at the current revision. |
| GET | `/api/v1/csrf/` | CSRF token and corresponding cookie for the local browser. |
| GET | `/api/v1/tasks/` | All tasks, newest first. |
| POST | `/api/v1/tasks/` | Validate and create a backlog task. |
| DELETE | `/api/v1/tasks/<uuid>/` | Delete a backlog task; return 204, 404 if missing, or 409 if already started. |
| GET/PATCH | `/api/v1/tasks/<uuid>/` | Read a task and save revision-checked changes to title, description, project, checkout, routing, and workflow before agent work starts. Supports an initial routing choice for inactive legacy tasks. |
| GET | `/api/v1/routing/` | Agent classifications, supported task approaches, and worker availability. |
| GET | `/api/v1/workflows/` | Ordered built-in workflow definitions, steps, outputs, validation, and approval points. |
| GET/PATCH | `/api/v1/workflows/<key>/graph/` | Read an authored graph or normal unmapped response; save a full graph with its expected revision. |
| GET | `/api/v1/work-types/` | Ordered work types with their recommended and assigned workflow keys and revisions. |
| GET/PATCH | `/api/v1/work-types/<key>/` | Read a work type or change its assigned workflow using its expected revision. |
| GET/POST | `/api/v1/repositories/` | List or register validated local Git repository roots. |
| POST | `/api/v1/tasks/<uuid>/actions/` | Apply a revision-checked human transition and queue its run when applicable. |
| GET | `/api/v1/tasks/<uuid>/runs/` | Attempt results, bounded live logs, and human decision history. |
| POST | `/api/v1/tasks/<uuid>/runs/<run_uuid>/cancel/` | Cancel queued work or request active-run cancellation. |
| GET | `/api/v1/tasks/<uuid>/workspace/` | Current code-change preview and fingerprint. |
| GET | `/api/v1/projects/` | Saved active projects, ordered by name and ID. |
| POST | `/api/v1/projects/` | Register a local folder or clone an HTTPS/SSH Git URL to a new folder. |
| GET/PATCH | `/api/v1/projects/<uuid>/` | Read a project or update its display name. |
| DELETE | `/api/v1/projects/<uuid>/` | Archive the project; keep files and associated tasks. |
| POST | `/api/v1/projects/folders/` | Browse visible child folders with repository markers, parent, breadcrumbs, and location shortcuts; defaults to the server user's home. |
| GET | `/api/v1/connections/github/` | Saved account identity and integration availability. |
| POST | `/api/v1/connections/github/auto-connect/` | Verify the saved account or connect the active CLI account. |
| POST | `/api/v1/connections/github/scan/` | Discover saved GitHub CLI accounts. |
| POST | `/api/v1/connections/github/connect/` | Verify and link the requested CLI login. |
| POST | `/api/v1/connections/github/verify/` | Verify the saved numeric GitHub identity. |
| DELETE | `/api/v1/connections/github/` | Remove the Torchbearer account link. |
| POST | `/api/v1/connections/github/browse/` | Browse accessible repositories and repository issues. |
| POST | `/api/v1/connections/github/project-owners/` | Suggest personal and organization board owners. |
| POST | `/api/v1/connections/github/projects/` | List an owner's GitHub Projects boards. |
| POST | `/api/v1/connections/github/project-issues/` | Browse a board's issues with repository and state filters. |

A task contains a UUID, title, description, optional nested project, execution repository, routing mode, optional frontier agent, resolved stage agents, next stage, current stage, revision, workspace metadata, completion timestamp, and creation/update timestamps. Titles are limited to 200 characters and descriptions to 10,000. New tasks always begin in `backlog`; creating a task or choosing routing never starts execution. Clients cannot directly set stage, revision, workspace metadata, or completion. Existing tasks can remain without a repository until planning starts.

Creation and Backlog edits accept an optional `project_id`. Selecting a project whose folder is a validated Git repository root with a commit registers or reuses its execution repository. Ordinary folders remain valid projects, with execution requiring a repository before planning starts. Legacy repository requests remain supported and update or clear the saved-project association when the repository changes. On creation, an explicit repository must match any selected project. A Backlog edit can clear its project and return to the default worktree settings.

A project has a UUID, a display name of up to 200 characters, a unique canonical absolute folder path, an archive flag and timestamps. Local registration accepts `path`, an optional `name`, and `source: "local"` (the default). Cloning accepts `source: "clone"`, `url`, a new destination `path` with an existing parent, and optional `name`. Folders may be ordinary workspaces or Git repositories. Filesystem operations run on the backend machine. Renaming only changes the display name, and PATCH cannot change the folder. DELETE archives the row; associated task responses keep the project details and archive flag. Re-registering an archived folder restores the same project ID. New tasks cannot select archived projects.

Adding a local project opens a focused native dialog over the task composer. Its explorer offers location shortcuts, clickable breadcrumbs, parent/child navigation, a current-folder filter, and optional path entry. Selecting a folder returns to the project form without changing the task draft; cancellation retains the previous folder and project selection. Browsing uses abortable requests and disables selection while loading or after an error, so a failed navigation cannot select a stale folder. Unreadable child entries are skipped; unreadable directory listings return a validation error with retry/navigation controls.

Folder listings include `path`, `parent`, `is_repository`, `breadcrumbs`, `locations`, and `folders`. Breadcrumbs and locations contain `name`/`path` pairs; each child also has `is_repository`. Locations include Home, existing Desktop/Documents/Downloads folders, and accessible Windows drives or the filesystem root. Repository markers detect a `.git` directory or file (including linked worktrees), without invoking Git for each row; execution still validates the repository separately. Repositories sort first, then ordinary folders, with names sorted case-insensitively. Listings cover only the current directory and do not recursively scan the disk.

Cloning runs Git without a shell, with noninteractive credentials, disabled Git hooks and file/ext protocols, and a 120-second timeout. HTTPS and SSH clone URLs are accepted; local paths and embedded HTTPS credentials are rejected. Git clones into a temporary sibling folder, then moves files into a newly reserved destination after success. Existing files are never replaced. Clone failures clean the temporary checkout and return an error without Git's raw output. This is a bounded synchronous operation, so the task dialog prevents dismissal or submission while it runs. Network authentication remains the responsibility of the machine's Git setup.

Django REST Framework serializers validate request data. Write requests explicitly use Django CSRF protection even for anonymous requests, and the React client retrieves a token before modifying tasks or projects. Directory browsing also uses a CSRF-protected POST to keep local filesystem listings behind the same verification. The interface displays validation or connection errors and preserves an unsuccessful draft.

Backlog tasks without agent history retain Delete with confirmation and failure recovery. Started tasks retain their workspace and history and cannot be deleted through the API. Repository and routing changes require the expected revision and are atomically limited to Backlog so they cannot race a start action. An unfinished legacy task without routing can make its initial choice outside Backlog only when no attempt is queued or running; subsequent changes are locked.

## Workflow catalogue assignments

The catalogue contains 19 work types and 15 reusable workflow definitions. Stable slug keys identify both. Each work type has protected references to its recommended and assigned workflows, a revision, and an update timestamp. Work-type metadata and workflow identities are read-only; authored workflow graphs are editable. Any catalogue workflow can be assigned to any type. Frozen data migrations add missing records without overwriting existing assignments.

Migration `0003_consolidate_workflows` folds `docs-as-code` into `plan-execute`, `contract-testing` into `spec-driven`, and `design-proposal` into `timeboxed-discovery` (renamed Discovery and design review). The shared definitions retain documentation verification, interface contract tests, and architectural decisions as applicable. Both recommended and saved references to retired choices move to their shared equivalents, including custom assignments on other work types. Other assignments remain unchanged. Each affected work type receives one revision increment and an updated timestamp so stale saves conflict. Retired choices are removed only after references move. Reversing restores the original catalogue choices and definitions, while saved references remain on their shared equivalents; the original choice within a merged group cannot be reconstructed.

Assignment PATCH accepts only `assigned_workflow` and `revision`. A conditional update increments the revision atomically; stale requests return 409 without changing the saved assignment. Unknown workflow keys return 400 and missing work types return 404. Writes require the same CSRF bootstrap as task and project changes. The client keeps unsaved selections during filtering, failed saves, and conflict recovery; reloading a conflicting assignment updates the saved value and revision while preserving the draft for explicit review and saving.

`WorkflowDefinition` stores a definition version and validated execution profile. New UI tasks select a protected work-type reference and atomically snapshot the assigned definition, procedures, outputs, validation, and work-type identity. Unstarted tasks can change type or explicitly refresh the snapshot through a revision-checked update. Catalogue assignment changes affect future selections and refreshes only. Existing tasks receive frozen legacy snapshots without changing their stages, attempts, or decisions; older API clients omitting work type keep the legacy contract.

Profiles describe procedures within Plan, Integrate, and Code Review; they do not create a separate agent process per step. The shared execution policy determines write, shell, and command-evidence requirements across prompts, adapter permissions, validation, and worker fingerprint checks. Profiled results add bounded `workflow_steps` and `artifacts` to the existing result envelope for Codex, Claude Code, and Pi. Reports reject unknown/duplicate steps, wrong-stage evidence, missing required steps, invalid command references, and unsupported contracts.

Discovery uses a read-only investigation in the Integrate stage and independent decision review in Code Review. Its artifact contains the question, sourced findings, alternatives/tradeoffs, recommendation, and limitations. It requires human approval at the same stage boundaries and explicit final acceptance, with no passing-shell-command requirement. Code-change profiles retain implementation validation requirements. Legacy results remain readable without inventing procedure evidence.

`WorkflowDefinition` also stores nullable graph JSON, an independent graph revision,
and its update timestamp. Migration `0005_plan_execute_graph` seeds Plan and execute.
Migrations `0007` through `0020` seed the other 14 built-in maps individually. Each
seed populates an unmapped row, and its reverse clears only the untouched initial
graph. A graph is authoritative for the map and catalogue display when present. The list serializer projects its
topologically ordered descriptions, outputs, validation checks, and approval points,
including conditional applicability, into the legacy catalogue fields. Persisted
flat lists remain the fallback for unmapped workflows. Task snapshots continue to
freeze the built-in execution profile and its associated instructions, checks, and
outputs; map edits do not rewrite execution procedures or existing snapshots.
Migration `0006_merge_graph_and_profiles` joins the independent graph and profile
migration histories without additional data writes.

The graph contract is independent of React Flow: schema version, declared entry,
stable node/requirement/edge IDs, node descriptions and outputs, typed requirement
descriptions/applicability, optional iteration notes, positions, and descriptive edge
conditions. `backend/workflows/graph.py` enforces finite bounded JSON (256 KiB, at most
100 nodes, 300 edges, and 30 requirements/outputs per node), known fields and endpoints,
one reachable entry, nonempty requirements, unique identities/connections, and no
cycles. Iteration is explained within a node rather than represented by backward
edges. Conditions describe the definition; they are not executable rules.

Graph PATCH accepts only `graph` and integer `revision`. The first database operation
is a conditional UPDATE of an authored row at that revision, inside a transaction;
it increments the revision and timestamp together. Invalid documents return 400 with
field paths, stale saves or unmapped writes return 409, and missing keys return 404.
All graph writes require CSRF verification. Reads expose mapping availability via
`has_graph`, and graph detail uses `graph: null` for an existing unmapped workflow.

The map tab lazy-loads React Flow custom nodes and viewport controls. Dagre runs only
on explicit Arrange; saved node positions survive refresh and restart. The canvas
refits when the inspector changes its width and exposes complete text via the
inspector and equivalent ordered steps view. Editing maintains one local draft,
disables graph switching, retains errors and conflicts, and requires explicit
comparison/revision adoption before retrying a stale save. `frontend/src/lib/navigation.ts`
coordinates app links, query-tab changes, and browser history with a draft blocker;
native unload protection covers browser reload and closing. No draft is published
until Save succeeds. The isolated persistence script verifies graph edits and
positions across a real server restart.

## Workflow and workspaces

`backend/tasks/workflow.py` owns transitions. Every action requires the expected task revision; an atomic compare-and-swap rejects duplicate or stale requests. A database constraint limits each task to one queued or running attempt. The task stores `routing_mode` and `frontier_agent`; `routing.py` owns agent classifications and derives stage agents without column assignments. The selected agent is snapshotted when queuing, so existing attempts retain their identities.

Start Planning queues Plan. Successful runs stay in their column awaiting human review. Approval moves Plan to Integrate, Integrate to Code Review, and Code Review to Final Approval; transitions into working stages atomically record approval and queue the next run. Final approval records completion without a new column or automatic merge. Refinement retains its complete decision summary as a required Plan artifact. It fixes repository and routing choices and retains workspace history. A retrospective uses the accepted Code Review record and the full recorded session, and cannot reopen or edit the task. Retry, revision, cancellation, and send-back decisions are recorded independently of agent output. Failed Integrate or Code Review runs wait for human-directed rework or retry. Rework returns to Integrate and passes through testing and review again; only a successful current Code Review can receive final approval.

Every started-task stage presents the chronological task conversation instead of a run selector and separate report/revision form. The initial task is the first human message; run feedback and results provide subsequent messages and replies across stage boundaries. The CSRF-protected `plan_message` action requires nonempty feedback of at most 4,000 characters, the current revision, the latest Plan run, and no active attempt. It queues another read-only Plan attempt without advancing the task. Blocked clarification replies are normal conversation turns. Other working stages use the existing `revise` and `send_back` actions; the composer identifies the chosen action and target agent before submission. Final Approval only accepts explicit human approval or a send-back request to Integrate. Completed tasks retain their conversation and offer an optional retrospective discussion without reopening implementation. Existing run and decision records persist the conversation without additional schema changes.

`WorkflowConversation` shares the installed T3 Code layout across Backlog refinement, Plan, Integrate, Code Review, Final Approval, and post-approval retrospectives: a compact task/project header, one flexible scrolling thread, flat assistant messages, rounded human messages, and an anchored composer. The textarea grows up to a bounded height and reflows as the window narrows; reading older turns does not move the composer or force scrolling back to the latest reply. `PlanningMessage` renders CommonMark and GFM through `react-markdown` and `remark-gfm`, with bounded horizontal scrolling for code and tables. Raw HTML is skipped, unsafe link protocols retain the library's default filtering, and Markdown images render their alt text without automatic remote requests. Errors and current-result approval stay beside the composer; each attempt's report, test evidence, and execution log remain in the thread. Code changes and human decisions are collapsible, and workspace metadata remains hidden in Plan. Stage changes reset the draft and composer target while retaining saved messages. Backlog creation/settings and board cards are unchanged.

Approval names the latest run and its fingerprint. That fingerprint covers HEAD, index changes, and contents and modes of tracked and non-ignored untracked files. Approval recomputes it; a queued handoff checks the same baseline before launch. Refinement, Plan, Code Review, and retrospective runs also compare before/after fingerprints and block review if files changed. Ignored caches are permitted. Submodules and nested repositories are rejected until their contents can be covered by the review contract.

`workspaces.py` resolves the checkout chosen when the task was created. **New worktree** creates a retained `torchbearer/<task_uuid>` branch and linked worktree under the data directory from the selected local branch or the source checkout's committed HEAD. It records the path, branch, and base commit before creating the worktree, and checks the Git common directory when reopening it. **Local checkout** records the project's current branch and snapshots its files when first queuing agent work. It keeps the same checkout across stages and requires that branch to be checked out for later runs. The execution repository locks when agent work starts.

`cli.py` resolves installed executables, including known Windows npm entry points without invoking a command shell. `adapters.py` checks versions and starts fresh non-interactive sessions through Codex JSONL, Claude Code stream JSON, or Pi JSON mode. Prompts travel over stdin and include the task, full approved plan, explicit implementation artifacts with validation commands, relevant rework findings, recent results, and human feedback. `prompts.py` selects required artifacts by approval and run sequence, recording their run IDs and contents independently of the six-attempt supplementary history. Planning specifies file-level steps, contracts, migrations, acceptance criteria, and validation sufficient for local implementation; missing or oversized required context blocks clearly. Code Review inspects the full changes in the worktree and requires passing implementation validation matching the approved implementation and current workspace fingerprints. CLI model/authentication defaults are reused, including Pi configuration; local inference setup is separate. Context, CLI version, selected agent, and result persist with each run; handoffs do not depend on vendor session IDs.

Results require `outcome`, `summary`, `details`, and `tests`. Integrate cannot report completion without reported passing validation commands. Protocol failures, nonzero exit codes, malformed results, permission denials, timeouts, and output limits never count as success. Log tails retain 128,000 characters, JSONL records are limited to 2 MiB, and lifetime output to 20 MiB. Code previews are capped at 64,000 characters and indicate truncation.

Chat preferences live in `Task.chat_settings`, keyed by execution stage. The task PATCH accepts `chat_stage` plus `chat_settings` separately from repository/routing updates, with the existing revision check and active-run guard. A stage's explicit provider overrides its routing default without rewriting the task's routing policy. Clearing its preferences restores that default. `capabilities.py` supplies bounded local discovery metadata through the agent catalog, while `chat_settings.py` validates model-dependent thinking and speed plus the stage's permission ceiling.

Queueing captures selections and the effective sandbox in `AgentRun.execution_settings`. Provider sessions bind the task, stage, workspace, and execution settings to a native conversation identifier. A new stage opens its own session using the saved workflow handoff. Providers with schema support receive the workflow report schema, and all reports pass the same backend result and fingerprint checks.

The session worker uses App Server for Codex, RPC for Pi, ACP for Antigravity, OpenCode's loopback HTTP API, and the Agent SDK for configured Claude accounts. Durable conversation input and request rows survive a browser reload. The worker retires unanswered process-bound requests on recovery and requires an explicit retry after an interrupted turn. The workspace subscribes to bounded server-sent events for live activity and retains the task flow snapshot for recovery.

When planning opens a new provider session or uses a legacy runner, the prompt replays all planning turns in sequence through `plan_conversation`, independently of the six-attempt supplementary history. A complete reply includes a self-contained current plan incorporating the conversation's decisions, so the latest explicitly approved result remains the implementation handoff. Clarification questions use a blocked outcome and cannot be approved. The 200,000-character context guard blocks oversized conversations without silently dropping earlier decisions.

## GitHub authorization

`cli.py` discovers GitHub CLI 2.81.0+ and reads structured account status.
Subprocesses use argument arrays, disabled prompts, a 15-second deadline, and
sanitized errors. Token environment overrides and debug output are removed.
The normal CLI configuration remains available, including GH_CONFIG_DIR.

`connection.py` links a named CLI account after verifying its numeric GitHub ID.
For every read, it obtains that account's token and verifies identity using the
same credential. Credentials exist in memory for the operation. SQLite stores
account metadata, the CLI login, and a connection UUID. Relinking rotates the UUID.
Disconnect and replacement fence in-flight results. The supported deployment uses
one Django process per data directory.

`api.py` retains the fixed-host, bounded HTTPS client and rejects redirects.
`repositories.py` shares authenticated repository discovery between Add Project and
issue import. `github_projects.py` queries ProjectV2 boards and items with signed,
account- and filter-bound cursors. GitHub applies issue-state and repository filters
before Torchbearer orders all matching items by issue creation date and paginates
the sorted result. Source issues retain their repository/number identity.

Opening Settings verifies saved connections and automatically links the active CLI
account when a CLI account has yet to be selected. Missing credentials require relinking,
while transient failures preserve account metadata. Existing App connections migrate
to an unlinked CLI state while preserving their identity. Historical migrations remain
available. See [GitHub setup and migration](github-app.md).

Demo and browser-test instances disable CLI access. Automated authorization checks
use fake credentials and mocked GitHub responses. GitHub CLI owns OAuth and storage.
Git clones resolve credentials through the host's Git/SSH setup.

## Local persistence

The default database is `.local/torchbearer.sqlite3`. `TORCHBEARER_DATA_DIR` moves the database, workspaces, and run artifacts together; relative paths resolve against the working directory. SQLite uses immediate transactions with a busy timeout to avoid deferred read-to-write lock upgrades between API actions and the worker. Transactions protect transitions and claims; no database transaction stays open during agent execution. Database files and generated workspaces are ignored by Git.

Django migrations are the source of schema changes. Merge migrations join the project, workflow, and task-routing histories; existing repositories become saved projects while task associations, project names, and archive state are preserved. Setup applies migrations without replacing existing data. Startup checks for unapplied migrations and does not reset or seed the database. The earlier routing upgrade leaves legacy task policies unset while preserving recorded attempts and completed tasks. The integrated-validation upgrade moves unfinished Test, Code Review, and Final Approval tasks to Integrate, increments their revisions, interrupts obsolete active attempts, and appends an explicit retry marker. Completed tasks and historical Test reports remain unchanged. Stop the launcher before migrating, then restart it.

API tests use Django's isolated test database. Browser tests start Django with a new temporary data directory, and restart verification starts two successive backend processes against one temporary SQLite database to check task, project and association persistence. These checks do not use the developer's normal database. Browser clone-success responses and API Git subprocess results are simulated; live remote authentication is not exercised.

Browser tests default to ports 15173 (Vite) and 18000 (Django), with overrides through `TORCHBEARER_TEST_FRONTEND_PORT` and `TORCHBEARER_TEST_BACKEND_PORT`. Both services receive the selected `TORCHBEARER_FRONTEND_PORT` and `TORCHBEARER_BACKEND_PORT`, keeping the Vite proxy and trusted frontend origin aligned. Development retains ports 5173 and 8000, allowing verification alongside a running app.

## Process lifecycle

`scripts/dev.py` manages Django, one agent worker, and Vite together. It checks ports and pending migrations, starts child process groups, forwards shutdown, and stops their trees if any service exits. Ports can be selected explicitly. Django's reloader stays disabled; source changes require restarting the launcher.

The worker holds an OS file lock for the configured data directory, preventing a second worker from recovering live jobs. It runs up to two queued attempts concurrently by default, with at most one active turn per checkout, and updates a heartbeat for the UI. On restart, previously running attempts become Interrupted and require an explicit retry. Queued work remains eligible to run. Cancellation is checked during execution and again atomically before saving success. Windows agents start suspended and are assigned to a kill-on-close Job Object before resuming. Worker death closes the job and stops its descendants. POSIX agents use a process group with a parent-monitoring host, and cancellation kills that group. A real-process test kills the worker during two concurrent runs and verifies descendant cleanup and queue recovery.

`scripts/check_launcher.py` verifies that the backend, frontend, and worker start and stop together using temporary data and available ports. Its Windows check requires a console to send Ctrl+Break; it was verified locally on Windows. CI runs this signal check on Linux, while API, build, browser, migration, and restart-persistence checks are configured for both Linux and Windows.

## Accountability and future work

Task stages and approvals are enforced by backend application services. Adapters report results and never directly advance task state. The local browser invokes explicit revision-checked decision endpoints; prompts instruct agents to avoid Torchbearer APIs and database files. This is a local single-user workflow boundary, not an authentication or hostile-process isolation boundary.

Keep future workflow rules in backend application services rather than in React event handlers or agent prompts. Agent adapters should translate approved work into external tool operations without becoming the source of task state or human authorization. A desktop wrapper can start the same local service and display the React interface; installation, updates, and bundled Python distribution are later work.

The first release is a local single-user development application. Multi-user authentication and remote access are future capabilities, and the current development configuration should remain local.

## Engineering practices

`backend/tasks/practices.py` contains self-contained, attributed adaptations of Matt Pocock's skills, selected per stage in `engineering_practices`. They preserve the stage's tool permissions and JSON report contract rather than invoking upstream workflows. Integrate owns behavior tests and final validation; reviewers keep Standards and Spec assessments separate and produce a final approval brief. See [engineering practices](engineering-practices.md).
