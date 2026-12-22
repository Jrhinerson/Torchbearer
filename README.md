# Torchbearer

Torchbearer is a local operations board that helps individual developers retain ownership of engineering decisions while coordinating coding agents.

The application uses React and TypeScript for its interface, Python and Django for its backend, and SQLite for persistent local storage.

The first implementation is described in [the foundation plan](docs/plans/001-app-foundation.md). Project planning conventions are recorded in [AGENTS.md](AGENTS.md).

## Desktop app

Torchbearer packages as a Windows x64 installer and as separate Apple Silicon and Intel macOS disk images. Launch Torchbearer from the Start menu or Applications. The app starts its own Django service and both workers. The installer includes Python, the compiled UI, and the Chromium used by the task Browser. Install Git, GitHub CLI, and any agent CLI you plan to use separately and authenticate them as usual.

The **Application checks** GitHub Actions workflow [selects checks from the changes](docs/ci.md). For packaging-sensitive PRs it calls **Desktop packages** to build an unsigned Windows installer and ad-hoc signed macOS disk images for validation. To download test builds, select **Actions → Desktop packages → Run workflow**, choose a branch and leave **signed** off. Manual builds upload all three targets and include the macOS updater ZIPs.

To build on the target platform, install Python 3.14 and Node.js 24 or newer, then run:

```text
npm ci --prefix frontend
npm ci --prefix desktop
python scripts/build_desktop.py
```

Find the `.exe` or `.dmg` under `desktop/dist/`. To launch from the checkout after setup, run `npm --prefix frontend run build` followed by `npm --prefix desktop start`. Run `npm --prefix desktop run smoke` to check the checkout app in an isolated profile, or pass the absolute path to a packaged executable after `--` to check the bundle.

Run `npm --prefix desktop run performance` after building the frontend to measure the desktop app with isolated fixtures of 40, 1,000, and 10,000 tasks. The JSON output records launch, board-update, and workspace-open times. Pass a packaged executable after `--` to measure the bundle. Set `TORCHBEARER_PERF_SIZES` and `TORCHBEARER_PERF_SAMPLES` to reproduce a particular run. Compare builds on the same machine with the same settings.

Desktop data defaults to `%LOCALAPPDATA%\Torchbearer` on Windows and `~/Library/Application Support/Torchbearer` on macOS. To continue using a development database, stop the development launcher and set `TORCHBEARER_DATA_DIR` to the absolute path of its existing `.local/` directory before starting the desktop executable. Keep that directory and its associated worktrees in place. Desktop startup applies pending migrations and backs up an existing database before upgrading its schema. The startup log is `desktop.log` in the desktop data directory.

### Desktop updates

Starting with 0.2.0, packaged builds check [Torchbearer on GitHub Releases](https://github.com/Jrhinerson/Torchbearer/releases) for stable updates. The refresh icon in the header shows when a download or restart is available. Downloads start on request. Restart waits for active agent runs and clones to finish, and queued work resumes after launch. The first updater-enabled version needs a one-time installation.

Configure Windows code signing and macOS Developer ID signing and notarization before public distribution. Set the GitHub Actions secrets `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`, `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID`. Set the repository variable `MAC_CSC_IDENTITY` to the Developer ID Application certificate identity. Use the same publisher identities for subsequent updates.

For a release, bump `desktop/package.json` and refresh its lockfile. Verify successful **Application checks** for the exact release commit, then manually run **Desktop packages** with **signed** enabled on the trusted release branch. Confirm both runs built the same commit before tagging it.

Download and extract the `Torchbearer-release-assets` workflow artifact. Attach all its files to a GitHub release tagged `v` followed by the desktop package version. Publish it as a stable release once both Mac architectures and Windows have passed an upgrade from the preceding signed build. The workflow only prepares assets. The public update feed uses `latest.yml` for Windows and a combined `latest-mac.yml` with both architecture-specific ZIPs for macOS.

## Try an interactive demo

After setup, build the UI and launch the demo from the repository root on Windows.

```powershell
npm.cmd run build --prefix frontend
.venv\Scripts\python.exe scripts\demo.py
```

On macOS or Linux use `npm` and `.venv/bin/python`. Open [the demo](http://127.0.0.1:5178/) or select another port with `--port`. Each launch creates a fresh temporary database and four sample Git repositories. Stop the server with Ctrl+C.

Use Ctrl+K to find **Fix duplicate webhook deliveries**, review Changes and Checks, or open Browser and press Go to annotate a sample invoice page. Create a task in Ledger to try planning and approvals. GitHub issues and agent replies are simulated. The initial running and queued examples stay in place until cancelled. Adding external projects is disabled.

To test the workflow and GitHub interactions against a fresh demo, run `node frontend/tests/interactive-demo.mjs 5178` in another terminal. This creates tasks and changes the sample data.

## Start locally

Prerequisites: Python 3.14, Node.js 24 or newer, and npm. Local verification used Node.js 26. On macOS/Linux, use `python3.14` in place of `python` if necessary.

From the repository root:

```text
python scripts/setup.py
python scripts/dev.py
```

Open **http://127.0.0.1:5173**. Operations groups tasks into **Backlog**, **Active**, **Needs you**, and **Done**. Click **New Task** in the header to choose a work type, preview its assigned workflow, and create a task. Tasks remain after refresh or restart. Cancel, Escape, or the close button retains the draft. Select an unstarted Backlog task?s title to edit it in the same form. Use **Save changes** to apply the edits, or expand the card to find its delete action. Ctrl+C stops all services; Ctrl+Break is also supported on Windows. Start Django and the worker without Vite with `python scripts/dev.py --backend-only`.

Use the left sidebar to navigate between **Operations** (`/`), **Workflows** (`/workflows`), and **Settings** (`/settings`). The Operations header includes **GitHub** and **New Task** actions. On desktop, the columns fill the available window height and scroll independently. Select a started task to open its workspace in the Operations content area. The workspace shows the current workflow step, conversation, and **Task details and actions**, with **Usage & cost** collapsed below recent activity. Open **Browser** alongside the conversation to inspect a site while composing a message. **Back to Board** returns to the Operations board with the same project filter. Agent rows show CLI availability and queued/running task counts. Each URL supports refresh and browser Back/Forward navigation.

Open **Settings → Themes** to switch between Light and Dark. Torchbearer starts in Neutral Dark, and Grove Green restores the original green palette. Your browser remembers a palette for each mode.

Setup creates `.venv/`, installs the pinned Python requirements, Chromium, and the frontend lockfile, and applies migrations without replacing existing data. Startup checks ports and unapplied migrations, then starts Django, the agent worker, and Vite together. After a schema change, rerun setup or apply migrations explicitly. Use `--backend-port` and `--frontend-port` with the launcher when the default ports are occupied; separate app instances also need separate data directories.

To run Torchbearer with editable sample data, set `TORCHBEARER_DATA_DIR` to a separate seeded directory and use the same `python scripts/dev.py` launcher.

Open **Browser** in the task header to show the pane beside the conversation. Drag its header grip or choose **Pop out** to move it to a separate window. Choose **Dock browser** or close that window to bring it back with the current page.

Drag the divider to change how much space the chat and browser each use. **Fit pane** makes the website respond to the pane size. Enter a width and height in pixels and choose **Set size** to test a fixed resolution while keeping the pane resizable.

Enter a public HTTP or HTTPS address, or start the app in the task checkout and enter its HTTP localhost address. Bare public domains default to HTTPS. Public browsing keeps history across sites. Each local session stays scoped to the selected dev server. Use **Reload** after edits if your local app uses WebSocket-based hot reload.

Choose **Pick element** to highlight elements as you hover, or **Select region** to drag a rectangle. Add your note beside the preview and choose **Attach to draft**. Workspace shows the note with its site and target so you can review or remove it before sending your message. Leaving the workspace page ends the browser session. On Linux, install Chromium's system dependencies with `.venv/bin/python -m playwright install-deps chromium` if setup reports missing libraries.

Vite refreshes frontend edits automatically. Restart the launcher after editing Python code; Django's automatic reloader is disabled so the launcher can reliably manage its process tree. These commands start local development services.

## Projects

Expand **Projects** in the sidebar to choose a saved project or return to **All projects**. Choosing a project scopes the Operations board and prefills New Task. In New Task, the **Project** field lets you search and select a different project for that draft. A Git project with an initial commit also supplies the repository used for agent execution. **No project** keeps a task unassigned. The selection stays with the draft when you dismiss the popup and stays selected for subsequent tasks until you change it. Existing registered repositories and their task selections are retained as saved projects when upgrading.

Use **Add Project** to open the local folder explorer. Navigate with Home, available common-folder and drive shortcuts, breadcrumbs, or **Parent folder**. Open a folder, then choose **Use this folder** and **Add and select project**. Git repositories and linked worktrees appear first with a **Git repository** marker; ordinary folders are also supported. **Filter folders** searches the current location, and **Enter a path** is an optional shortcut. **Change folder** reopens the selected location, while Cancel or Escape returns to the task draft.

Alternatively, choose **Clone a Git URL**, enter an HTTPS or SSH clone URL and the full path to a new destination folder, then **Clone and select project**. **Browse parent** opens the same explorer to choose an existing parent and suggests a destination using the repository name. The machine running Django supplies the folders, Git installation and Git credentials. Cloning runs in the background so you can draft and save tasks while files download. Check the project for progress, cancellation, or retry. Existing destinations are preserved. The **GitHub** source uses the Settings connection to find repositories the app can access. Git still uses the host’s Git credentials for the clone.

Project names default to the folder name. Adding a project selects it while keeping the task title and description. **New project** creates a local Git repository under the data directory’s `projects/` folder or a parent you choose. You can save tasks before the first commit, and agent work becomes available once the repository has one.

Torchbearer generates a colored monogram from each project's name. Open **Project settings** from the sidebar or **Manage projects** to rename, pin, archive, restore, remove, and set task defaults. If a project has a saved custom icon, choose **Use automatic emblem** to switch it to a monogram. Changes to defaults apply when creating future tasks, and a draft can override them. Removing or archiving a project preserves its files, tasks, and worktrees. Re-adding the same folder restores its saved name and task associations. A project association does not execute any work.

## GitHub connection

Install GitHub CLI 2.81.0 or newer on the machine running Torchbearer and run
`gh auth login --hostname github.com`. The task board's **GitHub** button and
**Settings / Connections / GitHub** automatically link the active CLI account
when there is no saved link. **Change account** verifies and saves another CLI
account. GitHub CLI manages OAuth consent and credentials. **Disconnect** removes
the Torchbearer link. Opening GitHub from the task board can link the CLI account again.

On **Operations**, choose **Pull from GitHub**. Browse **Repositories** directly or
choose **GitHub Projects**, select an owner and board, and browse issues across its
repositories, with the newest issues first by creation date. The board picker supports
repository and open/closed filters.
Reading boards needs the `read:project` OAuth scope. The picker explains how to
grant access if needed. Choose an issue to populate an editable task draft, then
**Add to backlog** to save its source link. The draft's **Project** field chooses
the local Torchbearer project.

SQLite stores the selected account identity and CLI login. Torchbearer resolves
credentials in memory and verifies the numeric account identity for GitHub reads.
GitHub CLI owns credential storage and may use its configuration file when an OS
credential store is unavailable. Existing GitHub App connections adopt the active CLI account when Settings opens. See [GitHub setup and migration](docs/github-app.md).

Private HTTPS clones use Git's credential configuration. Run
`gh auth setup-git --hostname github.com` to configure GitHub CLI as Git's helper.
Git resolves clone credentials independently of the account chosen in Torchbearer.

## Configuration and data

| Setting | Default | Purpose |
| --- | --- | --- |
| `TORCHBEARER_DATA_DIR` | `.local/` | Local directory containing `torchbearer.sqlite3`. |
| `DJANGO_DEBUG` | `1` | Django development diagnostics; use `0` to disable. |
| `DJANGO_SECRET_KEY` | Local development value | Override Django's development signing key. |
| `TORCHBEARER_RUN_TIMEOUT` | `1800` | Maximum CLI execution time in seconds for a single run. |
| `TORCHBEARER_GITHUB_CLI_ENABLED` | `1` | Set to `0` to disable GitHub CLI discovery and API access. |

The backend listens at `127.0.0.1:8000`. Vite forwards `/api/` requests to it; its own port is fixed at `5173`. The service health endpoint is `/api/v1/health/`.

SQLite files, environment files containing secrets, dependency directories, builds, and test artifacts are ignored by Git. Data persists on disk rather than in browser state. To back up backlog records and routing configuration, stop the application and copy `.local/torchbearer.sqlite3`. Started tasks also need their worktrees and the original repositories' Git metadata; back up those together with the database to preserve executable workspaces.

## Workflow assignments

Open **Workflows** to manage application-wide defaults for 19 work types and 15 built-in engineering workflows. Work types appear alphabetically in up to three columns, reducing to two or one as available width narrows. Search by work-type name, description, or assigned workflow. Each card shows its saved assignment and recommended workflow.

Choose any workflow for any work type, then **Save**. **Cancel** restores the saved selection. **Use recommended workflow** prepares the original recommendation; choose **Save** to apply it. Assignments persist in SQLite across refreshes and backend restarts. Failed saves retain the selection for retry. If another tab changed an assignment, **Reload assignment** retrieves the latest saved value while keeping the chosen selection for review before saving again.

Overlapping practices share a workflow: documentation uses **Plan and execute** with documentation checks, API integration uses **Spec-driven development** with contract testing, and architecture and research use **Discovery and design review** with a reviewed decision. Distinct implementation practices retain their own workflows. See [engineering practices](docs/engineering-practices.md#workflow-catalogue) for the consolidation rationale.

The **Workflow map** tab displays one selected workflow as a directed acyclic graph. All 15 built-in workflows have editable maps. Select a node to read its full requirements, applicable checks, expected outputs, and conditions for continuing. Human approval points are labeled explicitly. **Ordered steps** provides the same content without canvas navigation and is the initial view on narrow screens. The selected tab and workflow survive refresh and browser Back/Forward navigation.

Choose **Edit workflow** to edit the selected map in one local draft. Change node titles/descriptions, requirements and their applicability, expected outputs, iteration notes, transitions, and positions. **Add step** appends a step after the selected terminal or the last terminal; fill its description and initial requirement before saving. Use the inspector's transition form or drag between connection handles; cycle-forming targets are unavailable. Removing a step lists the affected connections first. Reconnect any disconnected steps, then **Save workflow**, or **Cancel** to restore the saved definition. Arrow keys move a focused, selected node while editing; **Arrange** lays out the complete valid graph, and zoom/fit controls navigate the canvas.

Failed saves retain the draft. If another tab saved first, **Load latest to compare** shows the latest graph beside the draft. Copy the changes you want into the draft, then explicitly keep it against the latest revision and save, or discard it and use the latest. Leaving an unsaved draft offers **Keep editing** or **Discard changes**; reloading or closing the browser uses its standard unsaved-changes prompt. A save in progress disables editing and app navigation until it finishes. Saved requirements, transitions, and positions persist in SQLite across backend restarts.

Workflow maps describe node requirements and transitions; editing a map does not change the built-in execution profile or rewrite task snapshots. Catalogue migrations preserve saved assignments and edited maps. See the [DAG implementation plan](docs/plans/012-workflow-dag.md) for the individual rollout.

New tasks snapshot their selected work type's assigned workflow, including its version, procedure, validation, and outputs. New Task defaults to **Small change / routine maintenance**. Before agent work starts, task settings can change the work type or explicitly **Refresh workflow** from the latest assignment. The snapshot locks when refinement or planning starts; changing a catalogue default never rewrites existing tasks. Execution procedures remain built-ins.

Code workflows record procedure evidence and actual command results within the existing approval stages. **Discovery and design review** instead produces findings, source references, alternatives, a recommendation, and limitations, followed by independent decision review and explicit human acceptance. Discovery does not edit the repository. Earlier tasks retain a frozen legacy workflow and their original reports; API clients omitting work type continue to create legacy tasks for compatibility. See the [Operations plan](docs/plans/012-operations-board.md) for the implementation sequence.

## Agent routing

In **New task** or **Edit task**, choose **Codex**, **Claude Code**, **Pi**, **Antigravity**, or **OpenCode** under **Agent**. New tasks inherit the project's default agent, or Codex if the project has no preference. The selected agent runs the workflow unless you explicitly choose another agent for a stage. Pi uses its existing model configuration.

On upgrade, tasks and project defaults that automatically switched to Pi for integration move to **Frontier** and keep their selected frontier agent. Explicit stage choices and the agents recorded for queued, running, and completed attempts stay unchanged.

Click an unstarted Backlog task's title to edit its workflow, routing, or execution repository. Cards always show their title, project, workflow, attention reason, responsible agent, and expected route. Use the chevron to expand descriptions, routing details, actions, and footer. Unassigned tasks show **No project**. Expansion survives automatic updates; reloading collapses cards. Routing locks when refinement or planning starts. Each queued attempt records its own agent. Missing installations or execution failures never substitute another agent. Optional refinement and post-approval retrospectives retain their history.

Each card shows its responsible agent's logo at the far right of the title row, including while collapsed. Backlog cards show the planning agent; started cards show the recorded agent for their current stage, and Final Approval retains the reviewing agent's logo. A circular spinner appears directly left of the logo only while a run is executing. When a result awaits review, a task reaches Final Approval, or a run is blocked and needs human input, the spinner gives way to a slow gold glow around the whole card matching the selected navigation border. Queued, failed, cancelled, interrupted, and approved tasks remain still. Hovering the indicator or reading its accessible label identifies the agent and status; reduced-motion preferences replace rotation and pulsing with a steady ring or glow.

Install and authenticate each CLI you want to use, and configure its default model in that CLI. Torchbearer uses the CLI's existing authentication and model configuration. The task popup warns you if the selected agent is missing. Outdated versions, missing authentication, and permission denials appear as run errors. Current adapter version requirements are Codex CLI 0.162.0+, Claude Code 2.1.259+, and Pi 0.74.0+.

1. Create a task, select a saved Git project, and choose an agent. Use **Add Project** to register a local folder or clone a Git URL. You can change the project and agent in **Edit task** before work starts.
2. In **New task**, choose a Git project and a checkout. **New worktree** starts from the selected local branch or the current checkout's committed HEAD. The new branch and worktree are created on first refinement or planning. **Local checkout** runs directly in the project folder on its current branch and includes its existing files and changes. Click **Start planning** when the task is ready.
3. Open the task to plan through a conversation with the selected agent. Answer its questions, add context, and refine the plan with **Send message** (Enter to send; Shift+Enter adds a line). Messages and replies survive refreshes. Sending a message keeps the task in Plan; **Approve plan & start Integrate** explicitly approves the latest complete plan and starts implementation. The conversation continues through Integrate, Code Review, and Final Approval, preserving earlier messages and reports as the task advances.
4. Integrate implements the plan, writes tests, and runs validation, reporting actual command outcomes. Approve passing results to start Code Review, which inspects the complete task changes against the approved plan and test evidence. Every successful stage waits for human approval before advancing.
5. Approve Code Review to continue to Final Approval, then choose **Give final approval**. The task moves to **Done** with its accepted result and history. Merging and cleanup of any new worktree remain manual.

In Plan, each message queues a read-only reply with the full earlier planning conversation. **Stop reply** stops queued or running work; **Retry reply** retries a failed, stopped, or interrupted reply. You can prepare your next message while the agent is thinking. A failed send keeps your draft for retry. The latest complete plan contains the agreed decisions and is passed in full to implementation; a conversation exceeding the supported context limit blocks clearly instead of silently dropping earlier decisions.

The task's **Workflow** section shows its procedure diagram, responsible agents, and human gates. The current stage or approval gate is highlighted. Completed procedure steps come from the agent's structured report. Select a node with a recorded attempt to inspect it in **Task details and actions**.

The workspace places the workflow map above the scrolling chat, with Markdown replies and an anchored composer. The diagram and **Task details and actions** collapse on smaller screens to leave room for the conversation. Stage labels identify each attempt and agent. The conversation includes validation reports and logs. The composer expands with the draft and identifies its target agent. **Jump to latest** returns to the newest reply. Approve explicitly in the inspector or above the composer when the inspector is collapsed.

All agent conversations share the T3 Code-inspired 46rem reading column, rounded human messages, flat replies, and agent emblems, including refinement and retrospectives. Human messages support Markdown too. Hover a message or focus its controls to see its timestamp and **Copy message**; touch devices keep these controls visible. **Copy code** copies just the code block. Reading older messages pauses automatic scrolling; **Jump to latest** resumes following new replies, expanded logs, and layout changes.

Open the model button in the composer toolbar to search models across installed agents and set the thinking level, speed, and sandbox. **Speed** offers Standard and Fast when the selected Codex model advertises a priority tier; Fast can increase provider usage. Model changes reset thinking and speed to provider defaults. Preferences are saved separately for each task stage, including refinement and retrospectives. **Use task defaults** restores the original routing for that stage. Changes apply to subsequent messages and retries; queued and running attempts keep their captured settings, shown beside each reply.

**Sandbox** follows stage permissions by default. Choose **Read only** to restrict access further, or **Workspace write** during code-changing Integrate work. Planning, review, refinement, retrospective, and decision workflows remain read only. Codex uses its native sandbox; Claude and Pi restrict tools, and their read-only setting also removes shell access. Tool restrictions are not an OS sandbox. Approval prompts remain disabled for non-interactive execution; workflow approvals still require your action.

Codex models and their thinking/speed options come from `models_cache.json` under `CODEX_HOME` (or `~/.codex`). Claude uses stable CLI aliases, and Pi lists its locally configured models offline. Discovery failures leave **Provider default** available. Launch-time account or CLI errors remain visible in the attempt history. Default selections inherit the provider's local configuration; they do not pin a specific model version. Custom CLI command overrides retain provider defaults for Claude/Pi rather than running discovery commands through custom executables.

In Integrate and Code Review, choose the action in the composer: **Revise** reruns the current stage with your instructions, while **Send back** returns Integrate to Plan or Code Review to Integrate. The send icon and helper text identify the chosen action before submission. Code Review revisions retain their report-only permissions. Final Approval remains human-controlled: approve the result explicitly, or send a change request back to Integrate. Rework must pass implementation validation and Code Review again. **Stop reply** stops the running process tree or removes a queued attempt from execution. Completed tasks preserve their conversation and evidence; an optional retrospective adds read-only agent feedback without reopening implementation. Started tasks retain their history and workspace; only backlog tasks without agent history can be deleted.

When upgrading from column routing, stop the launcher before applying migrations and restart afterward. Open an unfinished existing task through its title or **Review step** to choose routing once after queued or running work finishes or is cancelled. Existing attempt agents and history are retained. Unfinished tasks in Test, Code Review, or Final Approval return to Integrate to produce current validation evidence; obsolete active attempts are interrupted and all historical reports remain readable. Completed tasks remain unchanged.

The worker can run two tasks in separate workspaces at once. Set `TORCHBEARER_CONCURRENT_TASKS` to a value from 1 through 8 to change the limit. Turns sharing a checkout run sequentially. Queued work survives shutdown, and interrupted attempts require explicit retry after reviewing the workspace. Start the worker with `python scripts/dev.py` or `backend/manage.py runagentworker` in this worktree's Python environment.

Workspace replies stream as agents work. Use **Queue message** to send a follow-up after the current turn or **Steer now** when the agent supports immediate input. Answer agent questions and permission prompts in the conversation. Workflow approval still requires a validated report for the current workspace snapshot.

Approvals are bound to both the latest result and the code snapshot. Edits after review invalidate approval, and edits after queuing block the next run once a checkout is bound to the task. Plan and Code Review results are blocked if tracked or untracked non-ignored workspace files change; ignored test caches can be generated. CLI tool permissions still apply, and CLIs run as the current OS user. Task checkouts containing submodules or nested repositories are not supported yet. Prepare required dependencies in the task checkout before validation.

Logs retain the last 128,000 characters per run. JSONL records are limited to 2 MiB and total CLI output to 20 MiB. Exceeding either limit fails the run.

Codex uses [App Server](https://learn.chatgpt.com/docs/app-server), Pi uses [RPC](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md), Antigravity uses [native ACP](https://antigravity.google/docs/cli/acp/), and OpenCode uses its [native HTTP API](https://opencode.ai/docs/build/api). Install Antigravity CLI 1.5.1+ or OpenCode 1.18.29+ and authenticate using the provider's CLI before selecting it. OpenCode's server binds to loopback with a generated password.

Claude uses the [Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview) when `ANTHROPIC_API_KEY` or a supported Claude cloud-provider environment is configured. Otherwise it uses the installed CLI. Set `TORCHBEARER_CODEX_TRANSPORT`, `TORCHBEARER_CLAUDE_TRANSPORT`, or `TORCHBEARER_PI_TRANSPORT` to `legacy` to select the previous runner. Custom `TORCHBEARER_<AGENT>_COMMAND` values accept JSON arrays of executable and fixed arguments. Codex, Claude, and Pi command overrides keep the legacy transport unless explicitly configured with `session`.

## Engineering practices

Each execution stage applies built-in engineering practices adapted from Matt Pocock's skills. Plan defines acceptance criteria and test boundaries; Integrate implements and validates; Code Review independently checks Standards and Spec and presents the implementation's validation evidence for final approval. **Refine task** optionally starts a read-only discovery session in Backlog; answer its questions in the workspace and start planning once it is ready. Refinement creates the task workspace, fixes the project and agent choices, and retains its history. Completed tasks offer **Run retrospective** in their workspace; it suggests follow-up work without changing accepted code or starting more tasks. No global skill installation is required. See [engineering practices](docs/engineering-practices.md) for the stage mapping and adaptations.

## Verify changes

Run the portable checks after setup:

```text
python scripts/check.py
python scripts/check_persistence.py
```

The first command runs Python lint/format checks, Django system and migration checks, API tests, frontend format/lint checks, TypeScript checks, and a production build. The second creates a temporary database and verifies that a task survives a real backend process restart.

To run Chromium integration checks on Windows:

```powershell
Set-Location frontend
npx.cmd playwright install chromium
npm.cmd run test:e2e
```

On macOS/Linux, run `npx playwright install chromium` and `npm run test:e2e` from `frontend/`. Linux may require `npx playwright install --with-deps chromium` to install browser system dependencies.

Browser checks use separate ports (frontend `15173`, backend `18000`), their own services, a fresh temporary database and repository, and deterministic fake agent CLIs. The regular development launcher can remain running. They never invoke authenticated models or use the developer's normal data. Override test ports with `TORCHBEARER_TEST_FRONTEND_PORT` and `TORCHBEARER_TEST_BACKEND_PORT`. Browser tests live in `frontend/tests/e2e/`, with screenshots and failure traces under the ignored root `test-results/` directory. Clone success and pending states use a simulated response; remote credentials and network access are not required by the suite.

Run `python scripts/check_launcher.py` from the repository root in a terminal to verify the backend, frontend, and worker start and stop together. Its Windows check requires a console to send Ctrl+Break. The restart and launcher checks also use temporary databases and available ports, leaving normal local data alone. Backend tests include killing a real worker process to verify child cleanup, queue persistence, and explicit retry of interrupted work.

Individual API tests: `.venv\Scripts\python.exe -m pytest -q` on Windows, or `.venv/bin/python -m pytest -q` on macOS/Linux. Individual frontend commands include `npm run dev`, `npm run lint`, `npm run typecheck`, `npm run format:check`, and `npm run build` from `frontend/`; use `npm.cmd` in PowerShell if required by its script execution policy.

## Structure and review

- [Architecture](docs/architecture.md): application boundaries, API contract, persistence, and process lifecycle.
- [Styling system](docs/styling.md): locally bundled Inter, semantic dark/light palettes, reusable controls, and styling verification.
- [Commit plan](docs/plans/001-app-foundation.md): frontend, backend, and database impacts for each planned commit.
- [Task routing plan](docs/plans/005-task-agent-routing.md): per-task approaches, detailed handoffs, Code Review, migration, and cleanup.
- [PR description draft](docs/pr-001-foundation.md): behavior, scope, and local validation results.

The application supports an Operations board, frozen task-specific workflows, reviewed discovery decisions, reusable projects, per-task agent routing, isolated worktrees, concurrent task conversations, retained evidence, and explicit human approval.

See the [CI policy and timing results](docs/ci.md) for application checks on Windows and Ubuntu and native packaging on Windows and macOS. All work is committed locally. The user handles pushing and opening a PR after their approval.
