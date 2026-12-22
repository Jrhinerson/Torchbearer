# GitHub Actions baseline at 436f6d9

## What could delay a merge?

On 2026-12-22 GitHub reported main unprotected, no required status checks and no active branch
rules. PRs #45 and #46 listed every reported check as optional, including external GitGuardian.
Historical protection settings are unknown. Recheck branch protection, applicable rules and
required contexts before changing triggers. Required-check latency is currently inapplicable.
Measure time to feedback separately from any wait for review or merge.

- Application checks ran on PRs targeting main, main pushes and manual dispatch. Validate and
  Browser checks each ran on ubuntu-latest and windows-latest. Validate covered Ruff, Django,
  migrations, API tests, frontend formatting, lint, build, persistence and Linux launcher shutdown.
  Browser ran Chromium integration, an isolated populated demo and Linux sandbox verification.
- Desktop packages ran for PRs touching backend, frontend, desktop, its workflow or the common
  and desktop build scripts, and on manual dispatch. Windows x64 used windows-latest, Mac ARM64
  used macos-15 and Mac Intel used macos-15-intel. Each ran updater tests, packaging, smoke and
  upload. Signed dispatch alone assembled release assets on Ubuntu. Main pushes did not package.
- Both workflows cancelled superseded runs for the same PR independently, with matrix fail-fast off.
  Keep PR merge-result checks and main push validation distinct. The PR head SHA below identifies
  the event. Default checkout tests the PR merge ref, whose exact historical tree is unverified.

## Historical attempts

All durations are seconds. Start is workflow creation in UTC (2026), or the retry's run start.
The runner, delay, execution and phases describe the last executed job. Delay is job creation
to start, a scheduling proxy. Execution is job start to completion. Phases show dependency setup
(frontend + desktop npm installs for Desktop), Chromium plus system dependencies, integration or
installer build, demo or smoke, and artifact upload. Other steps and gaps are excluded from phases.
Span is start to last executed job completion. The last job can succeed in a failed workflow.

| Event | Head | Run/attempt | Start | Outcome | Workflow | Runner | Delay | Execution | Phases | Span |
|---|---|---|---|---|---|---|---:|---:|---|---:|
| PR #43 | 591f2b3a21 | [50126027382/1](https://github.com/Jrhinerson/Torchbearer/actions/runs/50126027382/attempts/1) | 12-17 18:26:31 | success | App | windows-latest | 2 | 886 | 49 / 202 / 593 / 12 / – | 889 |
| PR #43 | 591f2b3a21 | [50126027365/1](https://github.com/Jrhinerson/Torchbearer/actions/runs/50126027365/attempts/1) | 12-17 18:26:31 | success | Desktop | macos-15 | 603 | 258 | 3+4 / – / 176 / 36 / 8 | 862 |
| PR #44 | a094c23b01 | [50142793723/1](https://github.com/Jrhinerson/Torchbearer/actions/runs/50142793723/attempts/1) | 12-17 19:50:10 | success | App | windows-latest | 2 | 989 | 44 / 232 / 651 / 18 / – | 997 |
| PR #44 | a094c23b01 | [50142793739/1](https://github.com/Jrhinerson/Torchbearer/actions/runs/50142793739/attempts/1) | 12-17 19:50:10 | success | Desktop | macos-15-intel | 4 | 767 | 9+13 / – / 618 / 49 / 14 | 780 |
| PR #45 | 06d82c3420 | [50324800307/1](https://github.com/Jrhinerson/Torchbearer/actions/runs/50324800307/attempts/1) | 12-18 15:17:49 | success | App | windows-latest | 2 | 779 | 33 / 160 / 546 / 14 / – | 782 |
| PR #45 | 06d82c3420 | [50324800321/1](https://github.com/Jrhinerson/Torchbearer/actions/runs/50324800321/attempts/1) | 12-18 15:17:49 | failure | Desktop | macos-15-intel | 3 | 384 | 3+5 / – / 290 / 35 / 13 | 388 |
| PR #45 | 06d82c3420 | [50324800321/2](https://github.com/Jrhinerson/Torchbearer/actions/runs/50324800321/attempts/2) | 12-18 15:34:16 | success | Desktop | macos-15 | 304 | 210 | 3+3 / – / 144 / 33 / 6 | 516 |
| PR #46 | 333081ea89 | [51096129239/1](https://github.com/Jrhinerson/Torchbearer/actions/runs/51096129239/attempts/1) | 12-22 15:28:59 | failure | App | ubuntu-latest | 7 | 809 | 26 / 281 / 479 / 13 / – | 816 |
| PR #46 | 333081ea89 | [51096129319/1](https://github.com/Jrhinerson/Torchbearer/actions/runs/51096129319/attempts/1) | 12-22 15:28:59 | failure | Desktop | macos-15-intel | 6 | 936 | 19+14 / – / 751 / 75 / 15 | 942 |
| push #45 | bbe8bef458 | [50331480340/1](https://github.com/Jrhinerson/Torchbearer/actions/runs/50331480340/attempts/1) | 12-18 15:52:43 | success | App | windows-latest | 2 | 952 | 43 / 192 / 662 / 18 / – | 955 |
| push #46 | 436f6d9454 | [51101707854/1](https://github.com/Jrhinerson/Torchbearer/actions/runs/51101707854/attempts/1) | 12-22 15:53:23 | success | App | windows-latest | 2 | 941 | 41 / 198 / 649 / 19 / – | 944 |

- PRs #43 and #44 finished both workflows successfully on attempt one in 889 and 997 seconds.
  Windows browser finished last in both. Sample size is two, with differing tests and build scripts.
- #45 Desktop ARM64 had no assigned runner or steps on attempt one. Cancellation came at +902s.
  Attempt two reused Windows and Intel timestamps from attempt one. ARM64 completed at +1503s
  from initial creation. Keep retry waits and carried results out of first-attempt timings.
- #46 Windows browser integration failed. Desktop ARM64 was cancelled without an assigned runner.
  Include these outcomes in reliability reporting and exclude them from successful comparisons.
- Cache hit rates, runner image versions and the split between download and system setup are unknown.
  Historical latency cannot establish the benefit of a change.

## Reproduction and comparison

Use GitHub CLI with read access. Substitute each linked run and attempt, retaining all pages.

```sh
gh api repos/Jrhinerson/Torchbearer/branches/main
gh api repos/Jrhinerson/Torchbearer/rules/branches/main
gh api repos/Jrhinerson/Torchbearer/actions/runs/RUN/attempts/ATTEMPT
gh api --paginate repos/Jrhinerson/Torchbearer/actions/runs/RUN/attempts/ATTEMPT/jobs
```

Capture run and job IDs, workflow revision, event, SHA, runner labels, conclusions, timestamps and
step timings. Exclude skipped, unassigned and invalid spans, including execution before attempt or
job creation. Record cancellations and missing checks explicitly. All first run starts here equal
workflow creation. For each PR update take the latest executed completion across applicable
workflows minus earliest creation. Report push and dispatch separately. Sum runner execution
only for compute cost. Report time to final outcome including cancellations and retries separately.

Compare successful first attempts on matched change types, test inventory, runner images and
cache conditions. Report counts, median, range, failures, retries and excluded samples. Also
compare each phase and work avoided. Measure classification overhead and retain distinct native
builds, fresh databases, browser sandbox checks and manual release boundaries. Selectively
skipping installers can defer discovery of packaging regressions until full validation.
