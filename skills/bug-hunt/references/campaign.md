# Bug-hunt campaign: a whole code base, area by area

`<skill>` is this skill's base directory (see SKILL.md); use its absolute path in commands.

Use this when the target is bigger than one run: a whole repository, or several modules (more than about 600 production files, or more than 10 components on high effort). One area = one workflow run.

## Phases

| Phase | When | What | Output |
|---|---|---|---|
| 1. Plan | once | area split, Upstream line, issue-tracker snapshots, cost per area | `plan.md`, `known-*-issues.md` |
| 2. Hunt & check | per area | refresh snapshots, run, `area.py`, spot-check CRITICAL/HIGH, `upstream.py` on every finding with a verdict each, report the area in the transcript | `areas/<AREA>-<name>/`, tracker row `checked` |
| 3. File | only when the user names findings ("file J03-B01") | fresh upstream re-check of that finding at the current upstream tip (a fixed or reported one is not filed), line numbers updated, the issue draft read once more, the target repository confirmed, then file one issue per finding | issue link in the findings index (`filed #n`) |
| 4. Rescan | later, on request | per area: re-verify each `open` finding at the new tip (still there? `gone at <sha>`), then hunt only the diff since the area's commit (`mode: diff`), new IDs continue the area's numbers | tracker rows and log updated |

The snapshot and the upstream check stay in phase 2: the snapshot is an input of the hunt (agents grep it, so known bugs are not found again), and checking each area right away keeps the per-area counts net of known bugs. Phase 3 repeats the check because upstream moves between hunting and filing.

## IDs

- Area codes: one letter for the code base plus two digits, `J01`, `T03` (`J07a`/`J07b` for a split area).
- **Reuse an existing area split** for the same code base: an earlier bug-hunt campaign, or a security audit campaign's areas table. Same codes, same paths. A bug `T03-B04` and a security finding `T03-F4` then point at the same area, and that tracker's per-area notes (known findings, by-design exclusions, what ships) feed the run's `known` and `context`.
- Without one, split it yourself: production code only (tests, fixtures, docs, generated code and build output go to Coverage gaps), every production file in exactly one area, about 600 files at most per area, cut along module or package boundaries so one area is one subsystem, most used first (the code users hit, then optional backends and tools).
- Findings: `<AREA>-B<nn>` (`T03-B01`), two digits, numbered in the report's order (severity, then file). The `B` keeps them apart from security `F` IDs.
- **Stable:** an ID never changes once in a tracker or an issue. A later run on the same area (another sub-path, a rescan) continues the numbers. A finding a later run drops stays listed, marked `gone at <sha>`.
- A single run outside a campaign still takes an area code: the code of the area holding its paths when a split exists, else an ad-hoc one (`X01`) noted in the report header.

## Campaign folder

`plans/<YYYYMMDD>-bug-hunt-<project>/` in the main checkout, never only in a worktree (a campaign outlives sessions); symlink it into the worktree's `plans/`. When the repository should not hold it (someone else's project), use a folder of the user's choice outside it. Start `plan.md` from `<skill>/references/plan-template.md`:

```
plan.md                    tracker
areas/<AREA>-<name>/       one per run: report.md, result.json, issues/<AREA>-Bnn.md, prove/ (rare)
```

Tracker `plan.md`:
- Header: repository, branch, where the area split comes from, effort per area, the `known` lists and the `context` notes every run gets (so any session can relaunch an area), the cost model, and **Upstream**: where fixes may already exist (upstream branch to compare, maintainers whose open PRs count, issue tracker). Ask the user for Upstream once when planning, if the repository does not show it (a fork's parent, `CONTRIBUTING`, earlier trackers).
- Areas table, as in the template: `| Area | Paths | Files | Lines | Status | Commit | Effort | Estimate | Confirmed (C/H/M/L) | Actual |`. `area.py` finds the Status, Commit, Confirmed and Actual columns by their header, so other columns may be added. Status: `planned → hunted → checked` (spot-checked, upstream-deduped, issue drafts written) `→ filed` (some or all issues filed by the user).
- Findings index: `| ID | Title | Severity | File:line | Status |`, Status `open`, `filed #<n>`, `fixed <sha>`, `in PR #<n>`, `rejected on review`, `gone at <sha>`.
- Coverage gaps: tests, fixtures, docs left out, and each run's `notReached`, one line each.
- Log: one line per run (date, area, commit, result).

## Running it

- Planning writes the campaign folder and `plan.md` right away (no agents, nothing run): areas table with files, lines, lines added in the last 60 days and the cost estimate per area, all `planned`. A later session continues from it. Then show the area list and the estimated cost in the transcript, and stop unless the user asked to run.
- Cost per area, medium: about 1.2M tokens plus 0.12M per thousand production lines, capped near 5M (6 researchers); high about 1.6×. Recalibrate in the tracker after the first runs. Over about 25k lines per area at medium, say that coverage thins (unread files) and offer high.
- Run areas two at once by default, in the tracker's order; one at a time, or another number, when the user says so, and only the named area when they ask for one. Each is its own run (Workflow tool or `hunt.mjs`, in the background), and the next area starts as soon as one finishes. Do the steps after a run (below) one area at a time: they all write `plan.md`. Before each launch check the stop condition (see Autonomous mode) and stop launching at the user's ceiling.
- After each run: `python3 -I <skill>/scripts/area.py <Workflow task output file, or the driver's result.json> <campaign> <AREA> <name> --commit <sha> --repo-url <url> --usage "<agents> agents / <tokens> / <min> min" --root <repo>` writes `areas/<AREA>-<name>/` (result.json, report skeleton, issue drafts with stable IDs) and updates the tracker (row `hunted`, findings index, coverage gap line, log). Then spot-check CRITICAL/HIGH, and check **every** finding, Low included, against upstream: `python3 -I <skill>/scripts/upstream.py <area dir> --root <repo> --commit <sha> [--branch <upstream branch, default the remote's default branch>] --prs <repo>:<maintainer> --issues <issue repos>` lists candidates (commits touching the file since the commit, maintainers' open PRs touching it, issues naming the class); read each candidate and write a verdict in the report's Upstream column (`fixed upstream <sha>`, `in PR #n`, `reported #n`, `dup of <ID>`, `no match` with any related item). Findings `area.py` flags as possible cross-area duplicates get `dup of <ID>` or a note why not; pairs it flags as possible same-area overlaps (same file, within 10 lines: the run's dedupe misses some same-root-cause pairs) get `overlaps <ID> (same root cause, fix together)` when one fix covers both. Set the row to `checked`, and report the area in the transcript right away, even in autonomous mode: how many confirmed by severity, the cost, and the 3–5 most notable bugs (every High/Critical, then the Mediums that matter most), one line each with the ID.
- When the project tracks bugs in an issue tracker, snapshot it as a known file in the campaign folder (`known-<tracker>-issues.md`: number, state, title; e.g. `gh issue list --state all --limit 5000 --json number,state,title`), refresh it before each launch, and pass it in `known`: agents only grep it. At the upstream step, search the tracker for each finding's class too.
- Between areas, add every confirmed finding so far (title + file:line) to the next run's `known` file, so cross-area duplicates (shared helpers) are not reported twice. Two areas running together cannot see each other's findings: rely on the possible cross-area duplicates `area.py` flags for that pair, then on the final duplicate check.
- Continue from the tracker: the next `planned` area.
- **Final duplicate check**, once no area is running and none is left to launch (all done, or the stop condition): `area.py` only pairs findings in the same file within 10 lines, so look for one bug reported at two places (a shared helper in one area, its caller in another).
  1. Read the whole findings index (ID, title, severity, file:line) and list the pairs or groups that may share a root cause: same symptom, same class or helper named, or one location calling the other. After an earlier final check (its log line), only groups holding a finding added since.
  2. For each group, read both findings' details and the cited code. Mark a duplicate only when one fix at one place resolves both; the same mistake in two separate places is two bugs, and when unsure keep both and note `see also <ID>`.
  3. Keep the first ID and set the other's Status to `dup of <ID>`, in the index and in its area report. When the duplicate names the better location or the higher severity, copy that to the kept finding and its issue draft. Never delete or renumber a finding.
  4. Log one line: groups looked at, duplicates marked, distinct findings left. Report the duplicates in the transcript, one line each, and give the campaign's total as distinct findings.
- **Issue check (optional)**, after the final duplicate check: compare the findings with the project's open and closed issues, to mark what is already reported and what maintainers decided is not a bug or will not fix. On the user's ask, or offered in one line; see `issue-check.md`.

## Autonomous mode

When the user hands the campaign over ("be autonomous", "run it until X"), run without asking anything until the stop condition:
- Stop condition: the user's (e.g. a usage ceiling, a number of areas, a token budget, a date). Default: when a tool reports the plan usage (for example `get_usage` in the Claude desktop app), 80% of any weekly window; without one, three areas (count the ones running). Check it before each launch, adding the estimate of any area still running, and launch only while under the ceiling; areas already running are left to finish, even past it. When the usage tool answers "unavailable", wait a minute and read once more; with no reading, launch nothing.
- Recalibrate the per-area estimate from each finished area (its usage delta).
- Concurrency: the user's (e.g. one area at a time), default two. Launch the next area as soon as one finishes, in the tracker's order.
- Decide what you would otherwise ask, and write the decision in the area report and the tracker log: severity changes after a spot-check, duplicates across areas (keep the first ID, mark the other `dup of <ID>`), a finding the upstream already fixed (`fixed upstream <sha>`), an area to split or run at `high` because its `notReached` list is long (log it as a follow-up, do not rerun unasked).
- Failures: a run that errors or returns nothing is resumed once (`resumeFromRunId`); if it fails again, set the row to `failed: <reason>` and go on with the next area.
- Never file issues, open PRs, push, or prove findings in autonomous mode: those stay the user's call. Write the issue drafts only.
- Context: keep the transcript short per area (the table and the High/Critical lines); everything else goes to the files. Compaction may happen mid-campaign: the tracker is the state, so resume from it.
- At the stop: the final duplicate check (above), the issue check if the user asked for it at the hand-over, then a summary in the transcript (areas done, findings by severity, the most serious ones, usage left, what is next) and the same in the tracker log.

## File (phase 3)

Only on the user's ask, naming the findings; approval for one is not approval for the next.
1. Fresh check: fetch the upstream branch, rerun `upstream.py` for the finding, search the target tracker for its class and symptom. Fixed, already reported, `dup of <ID>`, `not a bug per #n` or `won't fix per #n`: mark it in the index, do not file (for a duplicate, file the kept ID instead, if the user agrees; for a maintainers' decision, only if the user overrules it).
2. Re-read the cited code at the current tip; update file:line in the draft if the code moved; if the bug is gone, mark `gone at <sha>`.
3. Target: the tracker the user names, else the one the campaign's Upstream line names; ask when unsure (a fork's bug may belong upstream).
4. File the draft as written (title, body); add labels only if the user asked. Record `filed #n` in the findings index and the log.
