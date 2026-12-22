# CI checks and release builds

## Which jobs run?

[Application checks](../.github/workflows/ci.yml) runs on PRs to any branch, main pushes and
manual dispatch. One [classifier](../scripts/ci_changes.py) reads the complete diff per PR.
After classification, application and desktop jobs can run in parallel. For native
PR builds, Application checks calls [Desktop packages](../.github/workflows/desktop.yml)
without passing signing secrets. Desktop packages also supports independent manual builds.

Opening, reopening, updating the head or changing the target branch of a PR triggers a fresh
diff against its current base. When only the title or description changes, the workflow skips
all jobs in a separate concurrency group, leaving queued and running validation alone.

| PR scope | Examples | Application checks for any base | Desktop checks |
|---|---|---|---|
| Documentation | Root Markdown and files under `docs/` only | Skip matrix | Skip unit and package jobs |
| Tests | Frontend and backend tests, `fake_app_server.py`, Playwright configs, `tsconfig.test.json`, development requirements and listed validation scripts | All | Updater unit tests on Ubuntu |
| Routine | Feature TS, TSX or CSS and selected backend API modules | All | Updater unit tests on Ubuntu |
| Smoke | Board, task composer, browser UI, shared app styles, `fake_cli.py` used by the native smoke test | All | Unit tests, unpacked app and smoke tests on all three native targets |
| Package | Desktop, runtime dependencies, migrations, startup, workflows, build scripts, unrecognized paths | All | Unit tests, installers, packaged smoke tests and installer file checks on all three targets |

The broadest scope wins. The classifier compares the PR head with the merge base and counts
both sides of renames. Empty or unreadable diffs select full validation. A failed classifier
fails the workflow. Documentation-only PRs still run classification.
PR native jobs now appear under the Desktop packages call in Application checks. Recheck the
full check names before adding branch rules, especially for skipped matrices. The caller cancels
superseded PR runs. Both workflows retain read-only contents permissions.

Updater unit tests use Node built-ins and the local updater module. The standalone Ubuntu job
runs `npm test --prefix desktop` without installing or caching desktop dependencies. Native
builds and signed release assembly still install from the desktop lockfile.

Main pushes skip classification and run all four application jobs on the merged commit.
The Ubuntu application job also runs the updater test on every main push, avoiding a separate
runner and history fetch. Main pushes never build installers. Both manual dispatches bypass
classification and run the full selected workflow. For release instructions, see
[Desktop updates](../README.md#desktop-updates).

PRs produce no downloadable artifacts. A full PR build checks that the expected version and
architecture have a nonempty installer. The smoke test launches the bundled executable. It does
not test an upgrade. Windows PR builds use compression level 1. Manual builds retain level 5
and upload per-platform artifacts. Only a signed run assembles the checked release assets after
all native jobs pass. Publishing and testing upgrades remain manual. Deferring native builds
on routine changes means packaging regressions may first surface during a full build.

## Running the checks

Use the [project setup](../README.md#start-locally) in each worktree. Local defaults still include
all static checks and migrations. In CI, Ubuntu owns Ruff, Prettier and Oxlint. Both application
runners verify fresh migrations, Django, API tests, the TypeScript production build and restart
persistence. Ubuntu also checks launcher shutdown and the Linux browser sandbox.

After installing the Node Playwright Chromium shell, run these commands from the repository root.

```sh
python -m unittest discover -s scripts -p 'test_ci*.py'
npm run test:e2e --prefix frontend -- --config playwright.ci.config.ts
npm run test:e2e:demo --prefix frontend
```

The CI browser configuration uses the same runner with two independent projects. Override
any occupied port before starting Playwright. All four must be distinct integers from 1 to
65535 without leading zeros.

| Project | Backend | Frontend |
|---|---|---|
| Default integration files | `TORCHBEARER_TEST_BACKEND_PORT` (18000) | `TORCHBEARER_TEST_FRONTEND_PORT` (15173) |
| Routing and workspace-browser | `TORCHBEARER_TEST_SECONDARY_BACKEND_PORT` (18001) | `TORCHBEARER_TEST_SECONDARY_FRONTEND_PORT` (15174) |

Each project uses one worker, a separate Vite cache, a fresh repository,
its own worker processes and a freshly migrated temporary database. The populated demo runs
separately. This avoids migrating an unused database during setup. The regular local
`test:e2e` command remains serial. Retries stay off and traces are retained on failure.

Python drives the embedded browser. Node drives the test client. Both Playwright packages
report 1.65.1, but their Windows dry runs requested different headless shells (1254 and 1255).
Both launched from an isolated directory after cold and warm installs. Keep both until the
required revisions actually match. Retain Chromium system dependency installation. Pip and
npm cache outputs identify hits when available. An empty output means unknown.

## Evidence and remaining verification

The target is median feedback below 14m 49s (889 seconds) for comparable successful routine PRs
and zero routine installer builds. The [historical baseline](ci-baseline.md) includes links,
timing definitions and exclusions. Replaying PRs #43–46 classified all four as package-sensitive.
The two successful first attempts set the target, but none is a matched routine PR control.

Windows local measurements on 2026-12-22 used Python 3.14.4, Node 24.21.0 and the locked
dependencies. Durations below are elapsed seconds per invocation, excluding dependency setup.

| Measurement | Earlier path | Revised path |
|---|---:|---:|
| Browser integration, same 165 test IDs | 549.04 serial | 298.81 and 287.64 parallel |
| Separate populated demo | 11.99 | 9.98 and 11.29 |
| NSIS creation from the identical unpacked app | 57.23 at level 5 | 36.66 at level 1 |

The serial run overlapped other checks and packaging. The second parallel run overlapped
Windows platform validation (357.09s). All three browser runs passed 164 tests with the same
opt-in native session test skipped. Each demo run passed four tests. Two deliberately failing
isolated probes returned failure and saved distinct traces. The local full and platform-only
checks each passed 513 backend tests after redirecting pytest's inaccessible shared temp root
to a fresh directory. An unmigrated database and an unused import both failed their checks.

For the installer comparison, run the desktop package command twice with the same
`--prepackaged` directory, separate output directories, and `ELECTRON_BUILDER_COMPRESSION_LEVEL`
set to 5 then 1. The resulting installers were 430,605,755 and 462,608,715 bytes. Both passed
manifest size, SHA-512 and block-map checks. The full Windows builds and the unpacked-only
build passed smoke tests. A missing installer and a corrupted Python archive were rejected.
Runtime downloads took under a second locally. No extra cache or cross-job binary reuse was added.

**Hosted results are pending.** No runs were dispatched or rerun. These local samples cannot
establish the hosted median, cache efficacy, macOS timings or signed upgrade behavior. On the
next authorized runs, use the baseline procedure to append run links and measured outcomes for
matching PRs, main pushes and native targets. For routine PRs confirm one classifier finishes,
four application jobs and the desktop unit job run, and zero installers are built. Record
classification time, runner startup, cache states, step durations and failures. Verify full
builds separately, including macOS ARM scheduling and Intel installer time. If a comparable
pre-change cohort is unavailable, report the observed median without claiming a hosted speedup.
