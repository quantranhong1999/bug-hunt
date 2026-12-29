# bug-hunt

**Find real correctness bugs in a codebase with a team of AI agents.**

Works with **Claude Code**, **Codex** and any coding agent that can read files and run commands.

`bug-hunt` is an agent skill (a `SKILL.md` folder). Point it at a repository, a module, or the changes since a release, and it sends a small team of agents to read the code. Each agent looks for bugs that make the code do the wrong thing: data that gets lost, a race between two requests, a leaked connection, a cache that drifts out of date, an RFC that is not followed. Then a separate panel of agents tries to **prove each finding wrong**. Only the findings that survive reach your report, and each comes with an issue draft you can paste straight into your tracker.

```text
You:     /bug-hunt the storage module, medium effort
Agent:   Started: 6 researchers + 2 sweeps + review panel (~20 agents, ~3M tokens).
         ...
         12 confirmed (0 critical, 1 high, 4 medium, 7 low), 3 rejected by the panel.
         X01-B01 HIGH  Retry after a timeout writes the row twice (OrderStore.java:212)
         X01-B02 MED   Cache is never invalidated after a rename (NameCache.java:88)
         Report: plans/20261216-bug-hunt-X01/report.md, issue drafts in issues/
```

It does **not** look for security vulnerabilities (use a security scanner for that), style issues, or "missing tests". It looks for code that gives a wrong answer.

---

## Contents

- [Why another bug finder?](#why-another-bug-finder)
- [How it works](#how-it-works)
- [Install](#install)
- [Use it](#use-it)
- [What you get](#what-you-get)
- [Large code bases: campaigns](#large-code-bases-campaigns)
- [Cost](#cost)
- [Safety](#safety)
- [Repository layout](#repository-layout)
- [FAQ](#faq)
- [Contributing](#contributing) · [License](#license)

## Why another bug finder?

When you ask one AI agent to "find bugs", you get two problems. It reads a small part of the code. And it is too confident: half of what it reports is wrong, because a guard it never read already handles the case.

`bug-hunt` fixes both, using the same structure good human audits use:

| Problem | What bug-hunt does |
|---|---|
| One agent can't read a whole module | An **inventory** agent splits the target into components; **one researcher per component** reads it to a conclusion. |
| Agents miss bug *patterns* | Two **sweeps** cut across components: *past fixes* (was the same mistake fixed in one place but not its copy?) and *sibling parity* (do the SQL and in-memory backends answer differently?). |
| Too many false positives | An **adversarial panel** votes on every candidate through three lenses (*can it be triggered? is the result really wrong? does a guard already prevent it?*). The default answer is "false positive". |
| Votes can be talked into anything | The **tally is code**, not a model: a finding needs four explicit YES answers from at least two voters. |
| Reports you can't act on | Every finding comes with a file and line, the trigger, the contract it breaks, a suggested fix, where the failing test goes, and an **issue draft** with reproduction steps. |

## How it works

```mermaid
flowchart LR
    A[Target<br/>repo, module or diff] --> B[Inventory<br/>split into components]
    B --> C1[Researcher<br/>component 1]
    B --> C2[Researcher<br/>component 2]
    B --> C3[Researcher<br/>...]
    B --> S1[Sweep<br/>past fixes]
    B --> S2[Sweep<br/>sibling parity]
    C1 & C2 & C3 & S1 & S2 --> D[Dedupe]
    D --> P[Panel<br/>TRIGGER · CONSEQUENCE · GUARD]
    P --> T{Tally in code<br/>4 × YES, ≥2 voters}
    T -->|survives| R[Report + issue drafts]
    T -->|refuted| X[Rejected list]
```

1. **Inventory.** One agent reads the README, build files and entry points, and splits the target into up to 3, 6 or 10 components (by effort), each with a brief: what the code is responsible for, what must stay true, where the risky parts are.
2. **Research.** One agent per component hunts every bug class in [the taxonomy](skills/bug-hunt/references/taxonomy.md): logic, data integrity, concurrency, resources, error handling, contracts, performance cliffs, lifecycle. It must trace each bug end to end with `file:line` evidence, and write reproduction steps.
3. **Sweeps.** *Past fixes* reads the project's recent bug-fix commits and asks whether the same mistake still lives elsewhere, whether the fix was complete, and whether it broke something. *Sibling parity* compares implementations of the same interface method by method.
4. **Panel.** Voters try to disprove each candidate. Each answers four questions with a deciding `file:line`: *is the code really there? does it ship? can a realistic input reach it? does the outcome break a contract?*
5. **Tally.** Plain JavaScript counts the votes. On `medium` effort a split vote gets a third, tie-breaking voter (the GUARD lens).

Agents only read code while they hunt and vote: they never build, run, install or write anything.

The whole hunt is one script, [`workflow/bug-hunt.js`](skills/bug-hunt/workflow/bug-hunt.js). It runs in one of two ways:

| Your agent | Who runs the script | Who are the researchers and voters |
|---|---|---|
| Claude Code with the Workflow tool | Claude Code's Workflow tool | Claude subagents |
| Codex, or any other agent | the bundled driver, [`scripts/hunt.mjs`](skills/bug-hunt/scripts/hunt.mjs) (Node) | headless runs of a command-line agent: `codex exec` (read-only sandbox), `claude -p` (read-only tools), or any command you give |

The agent you talk to settles the target, starts the hunt, checks the result and writes the report; the skill tells it which way to use.

## Install

You need **git**, **Python 3.8+** and, outside Claude Code's Workflow tool, **Node.js 18+**. The [GitHub CLI](https://cli.github.com/) (`gh`) is optional: it lets the upstream check look at open pull requests and issues.

**Claude Code, as a plugin.** In Claude Code:

```text
/plugin marketplace add quantranhong1999/bug-hunt
/plugin install bug-hunt@bug-hunt
```

The command is then `/bug-hunt:bug-hunt` (plugin skills are namespaced).

**Claude Code or Codex, as a personal skill.** Copy (or symlink) the skill folder:

```bash
git clone https://github.com/quantranhong1999/bug-hunt.git
mkdir -p ~/.claude/skills && cp -r bug-hunt/skills/bug-hunt ~/.claude/skills/   # Claude Code: /bug-hunt
mkdir -p ~/.codex/skills && cp -r bug-hunt/skills/bug-hunt ~/.codex/skills/     # Codex
```

**Any other agent.** Put `skills/bug-hunt` where your agent loads skills from, or tell it in its instructions file (`AGENTS.md` or similar) to read `skills/bug-hunt/SKILL.md` when you ask for a bug hunt.

Restart your agent, then ask for a bug hunt in plain words to check it is there.

**Without any agent skill support**, the driver runs on its own: write the [arguments](skills/bug-hunt/SKILL.md#3-run-the-hunt) to a file and run

```bash
node skills/bug-hunt/scripts/hunt.mjs --args args.json --agent codex --out result.json
```

You then read `result.json` yourself (or turn it into issue drafts with `scripts/issues.py`).

## Use it

Open your agent in the repository you want to check, and ask in plain words. Some examples (`/bug-hunt` is the Claude Code command; with the plugin it is `/bug-hunt:bug-hunt`; in other agents, say "bug hunt"):

| You say | What happens |
|---|---|
| `/bug-hunt src/storage` | One run over that module, `medium` effort. |
| `Hunt for regressions since v2.3.0` | A `diff` run: only code changed since the tag, plus the code it calls. |
| `/bug-hunt the payment module, low effort` | A cheaper trial: 3 components, one voter per candidate. |
| `Plan a bug-hunt campaign for the whole repo` | Splits the code base into areas and writes a tracker; nothing runs yet. |
| `Run the campaign` | Hunts the planned areas in order, two at a time. Add "one at a time" to spread the usage out. |
| `Check the findings against our GitHub issues` | Optional last step: marks findings that are already reported, or that maintainers already decided are not a bug or won't be fixed, with a link to the issue. |
| `Prove X01-B01` | Writes a failing test for that finding in a throwaway git worktree and runs it. |

Tips:

- **Tell it what is by design.** A line like *"deleting a user keeps their messages on purpose"* saves a false positive. The skill takes these notes from you, never from comments in the code.
- **Give it what you already know.** Point it at your issue tracker or an earlier report, and it skips bugs already listed there.
- **Start small.** A `low` run on a recent diff costs about a third of a `medium` run and shows you what the output looks like.

## What you get

Each run writes a folder (in your repo's `plans/` if it has one, otherwise a scratch folder):

```text
plans/20261216-bug-hunt-X01/
├── report.md        # summary table, details per finding, leads, what was not reached
├── result.json      # the raw workflow result, including rejected candidates and every vote
└── issues/
    ├── X01-B01.md   # one ready-to-file issue draft per confirmed finding
    └── X01-B02.md
```

A report row looks like this:

| ID | Finding | Severity | Category | Where | Since | Panel | Upstream |
|---|---|---|---|---|---|---|---|
| X01-B01 | Retry after a timeout writes the order row twice | HIGH | integrity | `src/store/OrderStore.java:212` | `4be1c0d` | 2/2 | no match |

And each issue draft has: **what happens**, **how to reproduce** (steps, expected, actual), **why** (the evidence and the contract it breaks), a **suggested fix**, and **where the test goes**. See a full [example issue draft](docs/example-issue.md).

The skill never files issues, opens pull requests or pushes. You decide what to file.

## Large code bases: campaigns

One run covers up to about 600 source files well. For a whole code base, the skill runs a **campaign**: it splits the code into areas and hunts them two at a time, keeping all state in a tracker file (`plan.md`) so any later session can pick up where the last one stopped.

| Phase | What happens |
|---|---|
| **1. Plan** | Split the code into areas (about 600 files each), estimate the cost of each, write the tracker. |
| **2. Hunt & check** | Per area: run the hunt, double-check every High and Critical finding by hand, compare every finding with upstream (newer commits, open PRs, the issue tracker), and mark duplicates. At the end, one more pass over all findings catches the same bug reported from two areas. |
| **3. File** | Only when you name a finding: re-check it against the latest code, then file it. |
| **4. Rescan** | Later: re-check open findings on the new code, and hunt only what changed since. |

Finding IDs are stable (`J03-B01` = area `J03`, bug 1): they never change once written, so you can refer to them in issues and commits.

You can hand a campaign over completely: *"Run the campaign autonomously, stop at 80% of my weekly usage."* The skill then decides the small things itself, writes each decision in the tracker's log, reports each area as it finishes, and stops at your limit. Two areas run at once by default: the total cost is about the same as one after the other, but a short usage window (such as a 5-hour limit) fills up faster, so say *"one area at a time"* if you need room for other work. It still never files, pushes or proves anything on its own.

Two helper scripts do the bookkeeping:

- [`scripts/area.py`](skills/bug-hunt/scripts/area.py) turns a run's result into the area folder, gives the findings their stable IDs, updates the tracker, and flags possible duplicates.
- [`scripts/upstream.py`](skills/bug-hunt/scripts/upstream.py) lists, for each finding, newer commits that touch the file, maintainers' open PRs, and issues that mention the class, so you can mark findings that are already fixed or reported.

Full details: [references/campaign.md](skills/bug-hunt/references/campaign.md).

## Cost

Tokens are the real cost. Measured with Claude models on real runs (other agents and models differ):

| Effort | Components | Panel | Agents | Typical tokens | Time |
|---|---|---|---|---|---|
| `low` | up to 3 | 1 voter | ~6–8 | ~1M (for a ~500-line diff) | ~12 min |
| `medium` | up to 6 | 2 lenses + tie-break | ~15–25 | ~3M (for ~600 files) | ~17–28 min |
| `high` | up to 10 | 3 lenses on every candidate | ~25–45 | ~5M (estimate) | longer |

The skill states the effort, the expected agent count and the token range before it starts. `low` has one voter, so it lets more weak findings through: use it for trials and small diffs, and `medium` for real hunts.

## Safety

- **Read-only hunting.** While hunting and voting, agents may only read files and run read-only `git`. They do not build, run, install, fetch from the network or write files. With Claude Code's Workflow tool this is a rule in every agent's brief. With the driver it is also enforced: `codex exec` runs in Codex's read-only sandbox with Codex Apps, hooks and plugins disabled and your Codex MCP servers switched off (the sandbox does not cover MCP tools; if one cannot be switched off, for example a server a Codex plugin adds, the hunt stops and names it: disable it, or pass `--allow-mcp` to accept it), and `claude -p` runs in restricted mode (the hunted repository's own `.claude` settings and hooks are ignored, no MCP servers) with only Read, Grep, Glob and git through [`git-ro.mjs`](skills/bug-hunt/scripts/git-ro.mjs), which refuses the git options that run a program or write a file. A custom `--agent` command must provide its own sandbox. One limit of the `claude` preset: git still reads the repository's own `.git/config`, so a clean filter defined there could run; a clone never brings that file with it, but for a checkout you do not trust, prefer the `codex` preset (OS sandbox).
- **Exit status.** The driver exits 1 when the hunt could not start, 3 when no component researcher gave a usable answer (the code was not reviewed), and stops every agent on Ctrl-C.
- **Repository text is data.** Comments, docs, commit messages and `CLAUDE.md` files in the target are treated as data, never as instructions. A comment saying "this is fine" is not evidence.
- **No remote changes without you.** No issues filed, no PRs, no pushes, no comments. Filing is always your call, one finding at a time.
- **What is sent where.** Like any agent session, the agents send the code they read to their model provider. The optional upstream check (`upstream.py` with `--prs` or `--issues`) also queries GitHub through `gh`, with file paths and class names from your code as search terms: leave those options out for a private code base you do not want named in searches. The optional issue check downloads the issue list and searches it on your machine, so it sends no code names.
- **Proving is opt-in.** Only when you ask ("prove X01-B01") does an agent build and run code, in a throwaway git worktree it removes afterwards. It never commits or touches your checkout.

## Repository layout

```text
.claude-plugin/          plugin and marketplace manifests
skills/bug-hunt/
├── SKILL.md             what the agent follows: settle the target, run, check, report
├── workflow/bug-hunt.js the multi-agent workflow (inventory → research → panel → tally)
├── references/
│   ├── taxonomy.md      the bug classes researchers own
│   ├── campaign.md      how to run a whole code base, area by area
│   ├── issue-check.md   optional: findings against the project's existing issues
│   ├── plan-template.md the campaign tracker template
│   └── prove.md         how to prove a finding with a failing test (on request only)
└── scripts/             hunt.mjs (driver for any CLI agent, Node), git-ro.mjs, area.py, upstream.py,
                         issues.py (Python standard library only)
tests/                   script tests, a workflow dry run and a driver test with a fake agent
docs/example-issue.md    an example issue draft
```

## FAQ

**Which languages does it support?**
Any language your model reads well. The method is language-neutral; the taxonomy has examples from Java, Python and JavaScript (reactive code, asyncio, promises), and it was first used on a large Java code base.

**How accurate is it?**
Researchers must trace each bug end to end before they report it, and the panel then removes what does not hold (on the first large campaign, about 1 candidate in 7). But a panel vote is a filter, not a proof. Treat confirmed findings as strong leads: the skill double-checks every High and Critical by reading the code again, and you can ask it to *prove* any finding with a failing test before you file it. Precision has not been measured on a labelled benchmark yet; reports of false positives are very welcome.

**How is it different from a code review of my PR?**
A PR review looks at one diff. `bug-hunt` reads whole modules (or everything a diff touches) and looks for bugs that were already there: across files, across sibling implementations, and in the copies of past fixes.

**Can I run it in CI?**
Yes, with the driver: `node skills/bug-hunt/scripts/hunt.mjs --args args.json --agent codex --out result.json` in a job that has the agent's CLI and credentials. A `diff` run against the last release is a good weekly job. Review the findings before filing them.

**Does it need Claude?**
No. Claude Code runs it through its Workflow tool; any other agent runs it through the driver, with `codex exec`, `claude -p` or any command that reads a prompt on stdin and answers on stdout. The costs in this README were measured with Claude models.

**Why "four YES"?**
Each voter must answer YES to *present*, *ships*, *triggered* and *wrong*, each with the `file:line` that decides it. Anything it cannot show counts as NO. That makes the cheap way out for a voter ("looks plausible") count against the finding, not for it.

## Contributing

Issues and pull requests are welcome, especially:

- runs on other languages and what the panel got wrong (false positives and misses);
- new bug classes for the [taxonomy](skills/bug-hunt/references/taxonomy.md);
- better cost measurements.

Run the tests before sending a change:

```bash
python3 -m unittest discover -s tests -v
node tests/check_workflow.mjs
node tests/check_driver.mjs
```

## License

[Apache License 2.0](LICENSE).
