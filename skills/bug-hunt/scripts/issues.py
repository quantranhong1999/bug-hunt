"""Render one issue draft per confirmed finding of a bug-hunt result.

Usage: python3 -I issues.py <result.json> <out-dir> [--repo-url URL] [--commit SHA] [--report report.md] [--area T03]

Writes <out-dir>/<AREA>-Bnn.md (--area, default X01). With --report, a finding without an `id` takes the ID of the report table row
that cites its `path:line` (or its file name and line, when only one finding matches); an `id` in result.json always wins (the report may re-sort or re-rate); otherwise the order of `confirmed`.
A --report row's severity also overrides the finding's (e.g. "MEDIUM (panel: LOW)").
Drafts only: nothing is filed. Findings without a `reproduce` field (runs made before
it existed) get steps derived from `trigger` and `test`, marked as such.
"""
import json
import os
import sys


def link(repo_url, commit, path, line):
    if repo_url and commit:
        return f"[`{path}:{line}`]({repo_url}/blob/{commit}/{path}#L{line})"
    return f"`{path}:{line}`"


def render(n, f, repo_url, commit):
    rep = f.get("reproduce") or {}
    steps = rep.get("steps") or []
    derived = not steps
    if derived:
        steps = [f.get("trigger", "").strip()]
        if f.get("test"):
            steps.append("Or in a test: " + f["test"].strip())
    expected = rep.get("expected") or f.get("contract", "")
    actual = rep.get("actual") or f.get("consequence", "")
    votes = f.get("votes") or []
    tally = f"{sum(1 for v in votes if v.get('verdict') == 'TRUE_POSITIVE')}/{len(votes)}"
    proof = f.get("proof") or {}

    out = [f"# {f['title']}", ""]
    out += [f"**Severity:** {f['severity'].capitalize()} · **Category:** {f['category']} · **Where:** {link(repo_url, commit, f['file'], f['line'])}"
            + (f" · **Since:** `{f['since']}`" if f.get("since") else ""), ""]
    out += ["## What happens", "", f.get("consequence", "").strip(), ""]
    out += ["## How to reproduce" + (" (derived from the trigger; check before filing)" if derived else ""), ""]
    out += [f"{i}. {s.strip()}" for i, s in enumerate(steps, 1)] + [""]
    out += [f"**Expected:** {expected.strip()}", "", f"**Actual:** {actual.strip()}", ""]
    out += ["## Why", "", f.get("evidence", "").strip(), "", f"Contract: {f.get('contract', '').strip()}", ""]
    out += ["## Suggested fix", "", f.get("fix", "").strip(), ""]
    out += ["## Test", "", f.get("test", "").strip(), ""]
    if proof:
        out += ["## Proof", "", f"`{proof.get('status')}`: `{proof.get('testClass')}` `{proof.get('testName')}`", "",
                "```", (proof.get("failure") or "").strip(), "```", "",
                "The failing test is attached as a patch (test only)." if proof.get("patch") else "", ""]
    out += ["---", f"Found by a static bug hunt and confirmed by a review panel ({tally} votes)"
            + (", reproduced by a failing test." if proof.get("status") == "REPRODUCED" else "; not yet reproduced by running code.")]
    return "\n".join(out).rstrip() + "\n"


def main():
    args = sys.argv[1:]
    if len(args) < 2:
        sys.exit(__doc__)
    result, out_dir = args[0], args[1]
    repo_url = args[args.index("--repo-url") + 1] if "--repo-url" in args else None
    commit = args[args.index("--commit") + 1] if "--commit" in args else None
    with open(result) as fh:
        data = json.load(fh)
    area = args[args.index("--area") + 1] if "--area" in args else "X01"
    os.makedirs(out_dir, exist_ok=True)
    rows = []  # (id, path as written in the row, line, severity)
    if "--report" in args:
        import re
        with open(args[args.index("--report") + 1]) as fh:
            for row in fh:
                m = re.match(r"^\| ([A-Z]\d{2}[a-z]?-B\d+|BUG-\d+) \|", row)
                loc = re.search(r"`([^`]+\.\w+):(\d+)`", row)
                if m and loc:
                    cells = [c.strip() for c in row.split("|")]
                    # | ID | Finding | Severity | ...: the title is cell 2, the severity the first word of cell 3
                    words = cells[3].split() if len(cells) > 3 else []
                    sev = words[0] if words and words[0] in ("CRITICAL", "HIGH", "MEDIUM", "LOW") else None
                    rows.append((m.group(1), loc.group(1), int(loc.group(2)), sev, cells[2] if len(cells) > 2 else ""))
    used = set()
    for n, f in enumerate(data.get("confirmed", []), 1):
        # a row matches on the full path, or on the file name when the row gives only that
        cands = [r for r in rows if r[2] == f["line"] and r[0] not in used
                 and (r[1] == f["file"] or ("/" not in r[1] and r[1] == os.path.basename(f["file"])))]
        # an ID in result.json is authoritative (IDs are stable); the report gives an ID only to a finding without one
        if len(cands) > 1:  # two findings on one line (distinct bugs): the title decides
            title = str(f.get("title", "")).replace("|", "\\|").replace("\n", " ").strip()
            cands = [r for r in cands if r[4] == title] or cands
        row = next((r for r in cands if r[0] == f.get("id")), None) or (cands[0] if len(cands) == 1 else None)
        if row and f.get("id") and row[0] != f["id"]:
            print(f"warning: report row {row[0]} cites {f['file']}:{f['line']}, which result.json gives {f['id']}: kept {f['id']}", file=sys.stderr)
            row = None
        bug_id, sev = (row[0], row[3]) if row else (None, None)
        bug_id = f.get("id") or bug_id or f"{area}-B{n:02d}"
        if bug_id in used:
            sys.exit(f"two findings map to {bug_id}: give each an `id` in result.json or a distinct report row")
        used.add(bug_id)
        if sev:
            f = dict(f, severity=sev)
        path = os.path.join(out_dir, f"{bug_id}.md")
        with open(path, "w") as fh:
            fh.write(render(n, f, repo_url, commit))
        print(path)


if __name__ == "__main__":
    main()
