# Project management modeled on T3 Code

Status: Proposed implementation. Source analysis completed against the supplied
T3 Code download at `C:/Users/jorda/Downloads/t3code-main/t3code-main` and
Torchbearer baseline `7ef5fb0`.

Make projects a persistent part of Torchbearer's navigation, with one shared flow
for opening a folder, creating a repository, or cloning a repository. Preserve the
Operations board, task approvals, and retained worktrees while adopting T3 Code's
project entry points, lifecycle controls, and background clone experience.

## What the reference implements

These links point to the local source supplied for this analysis.

| Area                    | T3 Code behavior                                                                                                                                                                                                                                            | Torchbearer today                                                                                                                                       |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Add a project           | A shared command palette chooses an environment and then an existing folder, New project, an offered source-control host, or Git URL. Folder entry supports browsing and typed paths; an existing project is opened, and an archived project is unarchived. | Add Project exists inside New Task and supports the folder explorer or a Git URL. Adding an active saved folder returns a duplicate error.              |
| Create a project        | Managed folders live under the T3 data directory's `projects/`; creation claims an available slug, initializes Git, writes README/icon files, and attempts an initial commit. A failed first commit produces a warning while retaining the project.         | Existing folders and clones only; no fresh-repository flow.                                                                                             |
| Clone                   | Repository lookup precedes destination confirmation. A project is registered while cloning runs in the background, with stage/progress, cancellation, retry, and draft preservation. Supported SSH failures can fall back to HTTPS.                         | A request blocks on `git clone` for up to 120 seconds; the project is saved only after success. Destination browsing and staging cleanup already exist. |
| Identity and navigation | A physical project has a stable ID and workspace root in an environment. Repository identity can group multiple checkouts into a logical sidebar project, with configurable grouping.                                                                       | A project has a UUID, name, unique folder path, and removal flag. Task labels show the project, but navigation is application-wide.                     |
| Lifecycle               | Pin, Archive, and Remove are separate. Archive retains threads and files; removing a nonempty project requires force and deletes its threads, while leaving project files on disk.                                                                          | Remove sets `Project.archived=True`, hides the picker entry, and retains all tasks and files; re-adding restores the entry.                             |
| Settings                | Project settings cover name/icon, checkouts, defaults, actions/scripts, repositories, and worktree layout.                                                                                                                                                  | Rename and Remove are embedded in the task picker; execution defaults are selected per task.                                                            |
| Workspace scope         | Projects can be ordinary folders, Git roots, or workspaces with several repositories and external tracked folders. No project threads use managed scratch storage.                                                                                          | Ordinary folders and No project are valid task associations, but agent execution requires one committed Git root and one task worktree.                 |

Primary reference locations:

- [Project contracts](/C:/Users/jorda/Downloads/t3code-main/t3code-main/packages/contracts/src/project.ts:181)
  define identity, presentation, defaults, tracked folders, and lifecycle fields.
- [Add project orchestration](/C:/Users/jorda/Downloads/t3code-main/t3code-main/apps/web/src/components/CommandPalette.tsx:1121)
  supplies the source choices; [folder submission](/C:/Users/jorda/Downloads/t3code-main/t3code-main/apps/web/src/components/CommandPalette.tsx:2059)
  handles existing projects, archive restoration, draft transfer, and creation.
- [Shared project operations](/C:/Users/jorda/Downloads/t3code-main/t3code-main/packages/client-runtime/src/operations/projects.ts:197)
  centralize provider readiness, path rules, and clone destination inference.
- [Managed project creation](/C:/Users/jorda/Downloads/t3code-main/t3code-main/apps/server/src/project/ManagedProjectFolders.ts:397)
  owns folder allocation and repository scaffolding.
- [Clone tracking](/C:/Users/jorda/Downloads/t3code-main/t3code-main/apps/server/src/project/ProjectCloneTracker.ts:98)
  owns progress and operation lifecycle; [repository cloning](/C:/Users/jorda/Downloads/t3code-main/t3code-main/apps/server/src/sourceControl/SourceControlRepositoryService.ts:445)
  implements transport fallback.
- [Project service](/C:/Users/jorda/Downloads/t3code-main/t3code-main/apps/server/src/project/ProjectService.ts:593)
  validates and commits mutations, backed by command receipts, events, and SQLite
  projections. [Deletion](/C:/Users/jorda/Downloads/t3code-main/t3code-main/apps/server/src/project/ProjectService.ts:769)
  explicitly handles child threads.
- [Logical grouping](/C:/Users/jorda/Downloads/t3code-main/t3code-main/packages/client-runtime/src/state/projectGrouping.ts:162),
  [sidebar folders](/C:/Users/jorda/Downloads/t3code-main/t3code-main/apps/web/src/components/sidebar/SidebarProjectFolderHeader.tsx:45),
  and [project settings](/C:/Users/jorda/Downloads/t3code-main/t3code-main/apps/web/src/components/settings/ProjectSettingsPanel.tsx:174)
  provide the management surfaces.
- [Multi-repository behavior](/C:/Users/jorda/Downloads/t3code-main/t3code-main/docs/user/multi-repo-projects.md:1)
  describes the execution implications of broader project workspaces.

Torchbearer's reusable foundations are
[project services](/C:/Users/jorda/.t3/worktrees/Torchbearer/t3-35eaac2f-823e197b7fb6b11e/backend/projects/services.py:15),
[the picker](/C:/Users/jorda/.t3/worktrees/Torchbearer/t3-35eaac2f-823e197b7fb6b11e/frontend/src/features/projects/ProjectPicker.tsx:8),
[Operations filtering](/C:/Users/jorda/.t3/worktrees/Torchbearer/t3-35eaac2f-823e197b7fb6b11e/backend/tasks/operations.py:41),
and [task workspaces](/C:/Users/jorda/.t3/worktrees/Torchbearer/t3-35eaac2f-823e197b7fb6b11e/backend/tasks/workspaces.py:34).
Operations and Activity already accept a project filter; the board currently
requests the unfiltered view. Extend these paths instead of adding another task
store or rebuilding repository execution.

## Adaptation decisions

The proposed delivery covers one local Django host, saved project navigation,
existing folders, new local repositories, GitHub repository selection, background
clones, lifecycle management, and defaults that Torchbearer can execute today.
Use Django services, REST, SQLite, and the existing launcher conventions; T3's
Effect services, WebSocket projections, and event sourcing are reference
architecture rather than dependencies to introduce.

- Keep each canonical folder as a separate saved project. Repository identity is
  descriptive metadata; a shared remote must never merge projects, retarget a
  task, or change the checkout used for execution.
- Distinguish Archive from Remove. Archive hides a project from normal navigation
  until restored; Remove unregisters it while preserving Torchbearer's task
  history. Neither changes running tasks, deletes files, or cleans worktrees.
  This deliberately differs from T3's thread-deleting Remove.
- Selecting a project in navigation filters Operations and Activity. New Task
  preselects that project for a fresh draft; an existing draft changes projects
  only through an explicit selection. All projects and No project remain available.
- Opening an existing project is idempotent. Re-adding an archived or removed
  folder restores the same UUID and saved name rather than resetting its metadata.
- Plain folders remain useful for organizing tasks. Cloning, missing folders, and
  repositories without HEAD are visible readiness states; starting agent work
  remains blocked until a committed execution repository is available. Refresh
  that association before first execution so a task drafted during cloning can
  become executable after cloning succeeds.
- T3's clone tracker is process memory, not a durable job queue. Use a persisted
  operation here so a Django or worker restart produces an explicit interrupted
  state with a safe retry; do not claim to resume a partial Git transfer.
- GitHub API access and Git clone authentication remain distinct. Reuse the
  existing GitHub App connection for repository discovery, while cloning uses
  host Git credentials. Do not add a GitHub CLI dependency or put app tokens in
  clone URLs, command arguments, browser state, or operation records.

## Prerequisites

No prerequisite Git commits outside this change. The baseline already contains
saved projects, the folder explorer, GitHub authorization infrastructure, and
project task associations. Follow the ordered commits below and commit locally.

Each implementation worktree must run `python scripts/setup.py` and use its own
`.venv`. Setup for this planning worktree completed successfully.

The checked-in GitHub App Client ID is unset. Live GitHub repository discovery
therefore requires publisher registration and the repository access documented
for that feature, including installation access for private repositories. Keep
the GitHub choice visibly unavailable with a connection/setup explanation until
those conditions hold; local folders, new repositories, and Git URL clones remain
usable. Confirm the minimal API permissions during implementation, without
assuming that identity-only authorization grants repository access.

## Proposed commits

### 1. `feat: add explicit project lifecycle and readiness APIs`

- **Frontend:** Extend project types and adapt existing labels and picker calls
  to explicit removed, archived, pinned, revision, and readiness fields, retaining
  the current user flow. Treat registration of an existing folder as selecting
  the saved project.
- **Backend:** Move registration and lifecycle rules into reusable project
  services, with canonical path comparison, idempotent restore, revision checks,
  and bounded Git readiness inspection. Add list filters and restore, pin, and
  archive mutations while preserving project/task execution compatibility.
- **Database:** Rename the old `archived` removal flag to `removed` without
  changing its meaning, and add `archived_at`, `pinned_at`, `revision`, and a
  unique canonical `path_key`. Backfill keys with collision detection that stops
  with actionable paths rather than merging or deleting existing records.

Retain the old response field `archived` temporarily as a deprecated alias for
`removed`; use `archived_at` for actual archiving. Update every internal
`archived=False` association lookup and removed-project label together, including
`tasks/serializers.py` and `tasks/workflow.py`. A dedicated status response should
distinguish ready, ordinary folder, no initial commit, missing, inaccessible, and
Git unavailable without running Git per task card on each poll.

Verification: upgrade fixtures with removed projects and existing task FKs;
repeated add/restore and preserved names; Windows case and separator aliases,
symlinks and linked worktrees; stale mutation revisions; missing Git/folders;
CSRF and read-only demo protections. Started tasks keep their saved workspaces.

### 2. `refactor: share project state and management dialogs`

- **Frontend:** Extract an app-level project provider and reusable add/manage
  dialogs from `ProjectPicker`, keeping the picker as a selection control. Model
  source, browse, destination confirmation, submitting, and error states
  explicitly so every entry point shares draft retention and focus behavior.
- **Backend:** **No changes.**
- **Database:** **No changes.**

Use `FolderBrowser` for both folder registration and clone parent selection.
Successful mutations refresh the shared registry and task labels; a late fetch
must not overwrite a newer rename or restore. Keep a separate callback for
standalone opening versus selecting a project for the current New Task draft.
Lift New Task draft state out of `Board` so visiting Settings cannot discard it;
retain conversation drafts by task ID when project navigation closes a workspace.

Verification: existing project browser tests, error retry, Escape/cancel, focus
return, nested dialog behavior, and untouched task title/description/routing.

### 3. `feat: add project navigation and scoped operations`

- **Frontend:** Add a Projects sidebar section with search, pinned entries,
  All projects, No project, and Add Project; provide keyboard-accessible menus
  for rename, pin, archive, restore, remove, and settings. Put the selected project
  and Board/Activity view in the URL, reuse the existing filtered endpoints, and
  preserve task and conversation drafts across navigation.
- **Backend:** **No changes.**
- **Database:** **No changes.**

Use `/?project=<uuid>` and `/?project=none`; no project parameter means All
projects. Preserve browser Back/Forward and refresh, cancel stale scope requests,
scope counts and Activity consistently, and retain the existing navigation
blocker. A project-scoped empty state offers New Task and Add Project; an unknown
or removed selection offers a return to All projects without assigning work to
another folder. Project status indicators summarize recorded task state.

Verification: URL history, deep links, matching Board/Activity results and counts,
archiving/restoration, concurrent rename/removal in another tab, project-scoped
creation, draft preservation, keyboard menus, and 390px/desktop layouts.

### 4. `feat: create managed local git projects`

- **Frontend:** Add New project to the shared source chooser with a name, folder
  preview, and optional parent selection; open/select the saved project on
  success. Surface first-commit warnings and the resulting execution readiness.
- **Backend:** Add a service and endpoint that atomically claim a new slugged
  directory, initialize Git, write a Torchbearer README and deterministic icon,
  and attempt the initial local commit. Respect configured branch/identity,
  report absent identity without changing global Git settings, and clean up only
  folders still owned by a failed unregistered creation.
- **Database:** **No changes.**

Default to `<TORCHBEARER_DATA_DIR>/projects`; the parent override is explicit in
the dialog. Handle collisions with visible suffixes and return the final path.
A failed initial commit retains the project and files with a warning, matching
T3; agent execution remains unavailable until HEAD exists. This flow creates
local repositories only.

Verification: actual temporary Git repositories, name/slug/path validation,
collision races, missing Git, missing identity, hooks disabled consistently with
existing clone policy, registration failure cleanup, and successful task start
after the first commit.

### 5. `feat: browse connected github repositories when adding projects`

- **Frontend:** Add a GitHub source showing connection readiness, paginated
  accessible repositories, search, owner/name or repository URL lookup, and a
  destination confirmation. Keep Git URL as the direct alternative and explain
  permission, connection, and rate-limit failures in the flow.
- **Backend:** Add a bounded repository listing/lookup service using the existing
  credential vault and refresh logic, returning only repository metadata and
  clean clone URLs. Normalize supported GitHub page URLs and owner/name inputs,
  distinguish API permission failures from throttling, and keep requests tied to
  the account active when they started.
- **Database:** **No changes.**

Extend the OAuth HTTP helper for bounded list responses and pagination; it
currently accepts only object JSON. Expose repositories the authorized app/user
can actually access rather than implying all account repositories are available.
Update publisher setup guidance for the permissions confirmed by this feature.
Keep Git URL validation for arbitrary supported hosts; add no other host account
integrations in this delivery.

Verification: disconnected/revoked/changed accounts, expired token refresh,
private access denied, pagination, empty results, URL normalization, stale search
responses, rate limits, and absence of secrets from API responses and logs.

### 6. `feat: run project clones as recoverable background operations`

- **Frontend:** **No changes.**
- **Backend:** Add start/status/cancel/retry operation endpoints and a dedicated
  clone worker launched and stopped by `scripts/dev.py`, leaving agent execution
  responsive. Use atomic destination reservations, owned staging directories,
  bounded progress parsing, process-tree cancellation, restart recovery, and
  transactional readiness finalization after a complete checkout is installed.
- **Database:** Add `ProjectOperation` with project FK, request idempotency key,
  sanitized source, destination key, state, attempt, stage/progress, heartbeat,
  cancellation request, bounded error, and timestamps. Enforce one active clone
  per canonical destination and retain terminal outcomes across restarts.

Register the project when an operation is accepted so tasks can be drafted against
it, but do not let it become an execution repository until clone completion.
Use queued, running, succeeded, failed, cancelled, and interrupted states; retry
claims a new attempt after validating that the destination is still safe. Recover
the boundary where Git finished but registration did not, without recloning over
existing files. Serialize cancellation against finalization so late Cancel cannot
delete a successful checkout.

Reuse the existing synchronous endpoint during transition. Background clones
report inactivity and permit cancellation rather than inheriting the blocking
request's two-minute deadline. Mirror SSH-to-HTTPS fallback only for recognized
authentication failures with an equivalent host URL; do not mask missing host-key
verification or rewrite arbitrary remotes. Removing a project with an active
clone must first cancel that operation, never let completion silently restore it.

Verification: competing destinations, duplicate POSTs, worker offline/restart,
cancel/retry races, progress redaction, SSH fallback, destination changes,
ownership-constrained cleanup, finalize/database failure recovery, and responsive
agent work during cloning. Real local Git fixtures verify filesystem behavior;
controlled subprocesses cover network and authentication outcomes.

### 7. `feat: keep project drafts usable during background cloning`

- **Frontend:** Switch the shared clone flow to background operations and show
  progress in the sidebar and a persistent project banner with Cancel and Retry.
  Allow task drafting while cloning, restore operation status after refresh, and
  preserve text and selections through errors and retries.
- **Backend:** Gate first execution on live project readiness and resolve the
  project's execution repository once cloning or the initial commit makes it
  available. Return specific blocked reasons while preserving existing workflow
  locking and task revision rules.
- **Database:** **No changes.**

Select the accepted project's UUID immediately and poll operation status while
it is active, backing off when the page is hidden. Resume from persisted status
after reconnect, not from a browser-only timer. A task already drafted or saved
against the project must work after clone success without requiring the user to
remove and reselect it. Do not automatically start agents when cloning finishes.

Verification: prompt entry during a slow clone, saved task execution afterward,
navigation/refresh/restart recovery, failed and cancelled clone retry, late status
responses, manual project changes while cloning, and accessible progress without
excessive announcements.

### 8. `feat: add project settings and inherited task defaults`

- **Frontend:** Add a Projects section to Settings, linked from sidebar menus
  and Manage projects, with name, curated icon/color, path/readiness, lifecycle
  actions, and supported task defaults. Show inherited versus explicitly chosen
  approach/frontier agent/work type, including a Use application defaults reset.
- **Backend:** Validate nullable project defaults using existing routing and
  workflow rules, and apply precedence of explicit task choice, project default,
  then application default at creation. Existing tasks, workflow snapshots,
  provider CLI model configuration, and running workspaces remain unchanged.
- **Database:** Add nullable default routing/work-type fields and validated icon
  metadata to Project, with constraints matching supported routing combinations
  and no backfill that rewrites existing tasks.

Store curated icon identifiers rather than arbitrary file paths or SVG markup.
Retain global workflow assignments; project work-type defaults choose from that
catalogue and new tasks still snapshot the current assignment. Update README
project guidance and the persistence check with the final behavior.
Adjust `createTask` and serializer default handling so an inherited value is not
mistaken for an explicit choice. Preserve legacy no-work-type requests and their
existing frozen-workflow behavior.

Verification: default inheritance/reset, explicit overrides, unavailable agents,
missing/removed work types, project revision conflicts, old task preservation,
icon safety, settings deep links, and restart persistence.

## Wider parity boundary

The following T3 features require separate execution/platform designs after the
commits above: grouping checkouts by repository across machines, adding projects
to another machine, multi-repository task workspaces and diffs, scratch execution
and promotion to projects, setup scripts/actions and custom worktree layouts,
auto-pull, and remote repository publishing. They are not prerequisites for this
project management delivery. Mobile/Electron clients and additional source-control
providers are also outside Torchbearer's current app surfaces.

In particular, do not expose multi-repository selection until worktree creation,
fingerprints, prompts, changes, approvals, and recovery all support it. The
current worker binds a task to one `Repository` and one branch; adding a list of
folders to Project alone would advertise execution the application cannot do.

## Completion checks

Add meaningful API, migration, service, and browser coverage in the commit that
introduces each behavior. Before completing implementation:

1. Run `python scripts/check.py` using this worktree's dependencies, then
   `python scripts/check_persistence.py` with disposable data.
2. Run the affected Playwright project, navigation, Operations, routing, and
   connection suites on isolated ports/data; verify the read-only demo rejects
   every new mutation and never starts a clone worker.
3. Exercise a real local folder, linked worktree, newly initialized repository,
   and temporary local clone through task creation and first execution. Use
   controlled GitHub responses for automated tests; perform a live private-repo
   discovery/clone check only with a configured app and authorized test account.
4. Verify restart persistence, upgrade preservation, two-tab conflicts, cancellation
   ownership, long paths/names, keyboard/focus behavior, both themes, and narrow
   screens. Update user documentation to distinguish API sign-in from Git credentials.
5. Commit locally only. No push, remote repository creation, or pull request.

This planning change adds no application behavior or schema. Implementation
verification above is required when the proposed commits are executed.
