# Changelog

## 0.1.0 (unreleased)

First public version.

- Multi-agent workflow: inventory, one researcher per component, past-fixes and sibling-parity sweeps, an adversarial panel (TRIGGER, CONSEQUENCE, GUARD lenses) and a vote tally in code.
- Campaign mode for whole code bases: area split, tracker template, stable `<AREA>-Bnn` IDs, two areas at once by default, autonomous runs with a stop condition, upstream check, a final duplicate check across areas, issue drafts.
- Optional issue check: compares the findings with the project's open and closed issues, and marks those already reported or that maintainers decided are not a bug.
- Proving on request: a failing test in the project's own suite, in a throwaway worktree.
- Works with any agent: Claude Code runs the workflow through its Workflow tool; `scripts/hunt.mjs` runs the same workflow with `codex exec`, `claude -p` or any command-line agent as researchers and voters.
- Packaged as a Claude Code plugin and marketplace; installs as a personal skill for Claude Code or Codex.
