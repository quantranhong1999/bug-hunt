"""Turn one workflow run of a bug-hunt campaign into the area's files and tracker rows.

Usage:
  python3 -I area.py <workflow-output.json> <campaign-dir> <AREA> <name> --commit SHA --repo-url URL
                     [--usage "agents/tokens/minutes"] [--root REPO]

- Reads the Workflow task output (JSON with a top-level "result", string or object) or a bare result.
- Writes <campaign>/areas/<AREA>-<name>/result.json, report.md (skeleton: header, table, per-finding
  details, unverified, leads, notReached, rejected count) and issues/<AREA>-Bnn.md.
- IDs: <AREA>-Bnn, sorted by severity then file, continuing after the highest ID of that area already
  in the tracker's findings index (stable IDs: a rerun never renumbers).
- Updates plan.md: the area's row (Status hunted, Commit, Confirmed C/H/M/L, Actual), appends the
  findings to the index (Status open), the notReached count to Coverage gaps and a Log line.
The report is a skeleton: spot-check HIGH/CRITICAL, add upstream marks, then set the row to `checked`.
With --root, `since` is filled for findings that lack it (git log -L on the cited line, best effort).
"""
import json
import os
import re
import subprocess
import sys

SEV = ["CRITICAL", "HIGH", "MEDIUM", "LOW"]


def arg(args, name, default=None):
    return args[args.index(name) + 1] if name in args else default


def load(path):
    with open(path) as fh:
        data = json.load(fh)
    if isinstance(data, dict) and "result" in data and "confirmed" not in data:
        data = data["result"]
        if isinstance(data, str):
            data = json.loads(data)
    return data


def votes(f):
    vs = f.get("votes") or []
    return f"{sum(1 for v in vs if v.get('verdict') == 'TRUE_POSITIVE')}/{len(vs)}"


def since(root, f):
    if f.get("since") or not root:
        return f.get("since", "")
    try:
        out = subprocess.run(["git", "-C", root, "log", "-1", "--format=%h", "-L",
                              f"{f['line']},{f['line']}:{f['file']}"], capture_output=True, text=True, timeout=60).stdout
        m = re.match(r"([0-9a-f]{7,})", out)
        return m.group(1) if m else ""
    except Exception:
        return ""


def cell(s):
    return str(s or "").replace("|", "\\|").replace("\n", " ").strip()


def add_log(plan, line):
    """Append a line at the end of the `## Log` section (sections after it stay after it); no section: end of file."""
    m = re.search(r"^## Log\s*$", plan, re.M)
    if not m:
        return plan.rstrip("\n") + "\n" + line + "\n"
    nxt = re.search(r"^## ", plan[m.end():], re.M)
    end = m.end() + nxt.start() if nxt else len(plan)
    body = plan[:end].rstrip("\n")
    return body + "\n" + line + "\n" + ("\n" + plan[end:] if nxt else "")


def main():
    a = sys.argv[1:]
    if len(a) < 4:
        sys.exit(__doc__)
    out_file, camp, area, name = a[:4]
    commit, repo_url, usage, root = arg(a, "--commit", ""), arg(a, "--repo-url"), arg(a, "--usage", ""), arg(a, "--root")
    data = load(out_file)
    # a failed or cut-short run is not a hunted area (older results lack `researched`: accepted)
    if data.get("started") is False or data.get("error") or data.get("cancelled") or "confirmed" not in data:
        sys.exit(f"the run did not complete ({data.get('error') or 'not started, cancelled or no confirmed list'}): the area was not reviewed; nothing written")
    if data.get("researched") == 0:
        sys.exit("no component researcher answered in this run (researched: 0): the area was not reviewed; nothing written")
    plan_path = os.path.join(camp, "plan.md")
    plan = open(plan_path).read()

    taken = [int(n) for n in re.findall(rf"^\| {re.escape(area)}-B(\d+) \|", plan, re.M)]
    start = max(taken, default=0) + 1
    conf = sorted(data.get("confirmed", []), key=lambda f: (SEV.index(f["severity"]) if f["severity"] in SEV else 9, f["file"], f["line"]))
    for i, f in enumerate(conf):
        f["id"] = f"{area}-B{start + i:02d}"
        f["since"] = since(root, f)
    data["confirmed"] = conf

    d = os.path.join(camp, "areas", f"{area}-{name}")
    os.makedirs(d, exist_ok=True)
    json.dump(data, open(os.path.join(d, "result.json"), "w"), indent=1)

    counts = {s: sum(1 for f in conf if f["severity"] == s) for s in SEV}
    nr = data.get("notReached") or []
    comps = [c["name"] for c in data.get("components") or []]
    r = [f"# Bug hunt {area} `{name}`", "",
         f"- Commit `{commit}`, mode {data.get('mode') or 'codebase'}, effort {data.get('effort')}. Components ({len(comps)}): {', '.join(comps)}.",
         f"- Skipped: {cell('; '.join(x if isinstance(x, str) else ' '.join(str(v) for v in x.values()) for x in data.get('skipped') or [])) or 'none'}. Not reached: {len(nr)} entries (below).",
         f"- Cost: {usage or 'see tracker'}. {len(conf)} confirmed, {len(data.get('rejected') or [])} rejected, {len(data.get('unverified') or [])} unverified, {len(data.get('lost') or [])} lost.",
         "- Upstream: TODO (the tracker's Upstream line: upstream branch since the commit, open PRs that count).", "",
         "| ID | Finding | Severity | Category | Where | Since | Panel | Upstream |", "|---|---|---|---|---|---|---|---|"]
    for f in conf:
        r.append(f"| {f['id']} | {cell(f['title'])} | {f['severity']} | {f['category']} | `{f['file']}:{f['line']}` | {('`' + f['since'] + '`') if f['since'] else ''} | {votes(f)} | |")
    r += ["", "## Details", ""]
    for f in conf:
        r += [f"### {f['id']} {cell(f['title'])}", "",
              f"- Trigger: {cell(f.get('trigger'))}", f"- Consequence: {cell(f.get('consequence'))}",
              f"- Contract: {cell(f.get('contract'))}", f"- Fix: {cell(f.get('fix'))}", f"- Test: {cell(f.get('test'))}", ""]
    if data.get("unverified"):
        r += ["## Unverified", ""] + [f"- {cell(f['title'])} `{f['file']}:{f['line']}`" for f in data["unverified"]] + [""]
    r += ["## Leads", ""] + [f"- {cell(l)}" for l in data.get("leads") or []] + [""]
    r += ["## Not reached", ""] + [f"- {cell(n)}" for n in nr] + [""]
    r += ["## Rejected", "", "; ".join(f"{cell(f['title'])} (`{os.path.basename(f['file'])}:{f['line']}`, {votes(f)})" for f in data.get("rejected") or []) or "none", ""]
    open(os.path.join(d, "report.md"), "w").write("\n".join(r))

    here = os.path.dirname(os.path.abspath(__file__))
    cmd = [sys.executable, "-I", os.path.join(here, "issues.py"), os.path.join(d, "result.json"), os.path.join(d, "issues"),
           "--report", os.path.join(d, "report.md"), "--area", area]
    if repo_url and commit:
        cmd += ["--repo-url", repo_url, "--commit", commit]
    subprocess.run(cmd, check=True, capture_output=True)

    # tracker: area row, columns found by header name (Status, Commit, Confirmed..., Actual...)
    rows = plan.split("\n")
    head = None
    for i, row in enumerate(rows):
        if row.startswith("| Area |"):
            head = [h.strip().lower() for h in row.split("|")]
        m = re.match(rf"^\| {re.escape(area)}( ⚠)? \|", row)
        if m and head:
            c = row.split("|")
            def put(prefix, value):
                # the column named exactly so, or so followed by a parenthesis: "Actual (agents / tokens)"
                j = next((k for k, h in enumerate(head) if h == prefix or h.startswith(prefix + " (")), None)
                if j is not None and j < len(c):
                    c[j] = f" {value} "
            put("status", "hunted")
            put("commit", f"`{commit}`")
            put("confirmed", f"{counts['CRITICAL']}/{counts['HIGH']}/{counts['MEDIUM']}/{counts['LOW']}")
            put("actual", usage)
            rows[i] = "|".join(c)
    plan = "\n".join(rows)
    dups = []
    for f in conf:
        for m in re.finditer(r"^\| ([A-Z]\d{2}[a-z]?-B\d+) \|[^\n]*`([^`]+):(\d+)`", plan, re.M):
            if m.group(2) == f["file"] and abs(int(m.group(3)) - f["line"]) <= 10 and not m.group(1).startswith(area + "-"):
                dups.append((f["id"], m.group(1)))
    same = [(a["id"], b["id"]) for i, a in enumerate(conf) for b in conf[i + 1:]
            if a["file"] == b["file"] and abs(a["line"] - b["line"]) <= 10]
    idx_head = "| ID | Title | Severity | File:line | Status |\n|---|---|---|---|---|\n"
    new_rows = "".join(f"| {f['id']} | {cell(f['title'])} | {f['severity']} | `{f['file']}:{f['line']}` | open |\n" for f in conf)
    assert idx_head in plan, "findings index header not found"
    pos = plan.index(idx_head) + len(idx_head)
    while plan.startswith("| ", pos):
        pos = plan.index("\n", pos) + 1
    plan = plan[:pos] + new_rows + plan[pos:]
    plan = plan.replace("- Each run's `notReached`: added here per area.",
                        f"- Each run's `notReached`: added here per area.\n- {area}: {len(nr)} not reached, see `areas/{area}-{name}/report.md`.", 1)
    plan = add_log(plan, f"- {area} hunted at `{commit}`: {len(conf)} confirmed ({counts['CRITICAL']}/{counts['HIGH']}/{counts['MEDIUM']}/{counts['LOW']}), {usage}.")
    open(plan_path, "w").write(plan)
    print(json.dumps({"dir": d, "confirmed": len(conf), "counts": counts, "ids": [f["id"] for f in conf], "possible_cross_area_dups": dups, "possible_same_area_overlaps": same,
                      "top": [(f["id"], f["severity"], f["title"][:110], f"{os.path.basename(f['file'])}:{f['line']}") for f in conf if f["severity"] in ("CRITICAL", "HIGH", "MEDIUM")]}, indent=1))


if __name__ == "__main__":
    main()
