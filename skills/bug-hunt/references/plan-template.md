# Bug-hunt campaign: <project>

- Repository: <root>, branch <branch>, hunted at the commit each area row gives.
- Area split: <where it comes from: an earlier campaign, a security audit, or made for this campaign>.
- Effort: medium per area unless the row says otherwise.
- Known lists every run gets: <absolute paths, e.g. known-github-issues.md>.
- Context every run gets (by-design behaviour, user decisions):
  - <one line each>
- Upstream: <upstream branch to compare>, <maintainers whose open PRs count>, <issue trackers>.
- Cost model: medium about 1.2M tokens + 0.12M per thousand production lines, capped near 5M; recalibrated after the first areas.
- Stop condition: <the user's, e.g. three areas, a usage ceiling>.

## Areas

| Area | Paths | Files | Lines | Status | Commit | Effort | Estimate | Confirmed (C/H/M/L) | Actual |
|---|---|---|---|---|---|---|---|---|---|
| X01 | `path/one`, `path/two` | 0 | 0 | planned | | medium | | | |

## Findings index

| ID | Title | Severity | File:line | Status |
|---|---|---|---|---|

## Coverage gaps

- Tests, fixtures, docs and generated code: not hunted.
- Each run's `notReached`: added here per area.

## Log

- <date> campaign planned: <n> areas.
