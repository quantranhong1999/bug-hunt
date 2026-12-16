"""Mark each confirmed finding of an area with what upstream already has, and fill the report's Upstream column.

Usage:
  python3 -I upstream.py <area-dir> --root REPO --commit SHA [--branch origin/main]
                         [--prs owner/repo:author ...] [--issues owner/repo ...] [--min-severity LOW]

For each confirmed finding (in <area-dir>/result.json), looks for:
- commits on --branch since --commit that touch the finding's file (`git log`): "touched <sha> <subject>";
- open PRs (drafts included) of the given authors that touch the file (`gh pr list --json files`);
- issues whose title names the file's class (`gh issue list --search "<Class> in:title" --state all`).
These are candidates, not verdicts: read each one and decide (fixed upstream, in PR, reported, or unrelated),
then edit the cell. Writes `upstream` into result.json and the Upstream cell of report.md, and prints a summary.
--branch defaults to the remote's default branch (origin/HEAD). Needs `gh` logged in for PRs and issues; the branch must be fetched.
"""
import json
import os
import re
import subprocess
import sys

SEV = ["CRITICAL", "HIGH", "MEDIUM", "LOW"]


def run(cmd, cwd=None, check=False):
    r = subprocess.run(cmd, capture_output=True, text=True, cwd=cwd, timeout=120)
    if r.returncode != 0 and check:
        sys.exit(f"failed: {' '.join(cmd)}\n{r.stderr.strip()}")
    return r.stdout if r.returncode == 0 else ""


def resolves(root, ref):
    return bool(run(["git", "-C", root, "rev-parse", "--verify", "--quiet", ref + "^{commit}"]).strip())


def multi(args, name):
    out, i = [], 0
    while i < len(args):
        if args[i] == name and i + 1 < len(args):
            j = i + 1
            while j < len(args) and not args[j].startswith("--"):
                out.append(args[j]); j += 1
            i = j
        else:
            i += 1
    return out


def default_branch(root):
    """The remote's default branch (origin/HEAD), else origin/main, else origin/master."""
    if root:
        head = run(["git", "-C", root, "symbolic-ref", "--short", "refs/remotes/origin/HEAD"]).strip()
        for b in ([head] if head else []) + ["origin/main", "origin/master"]:
            if resolves(root, b):
                return b
    return None


def one(args, name, default=None):
    return args[args.index(name) + 1] if name in args else default


def main():
    a = sys.argv[1:]
    if not a or a[0].startswith("--"):
        sys.exit(__doc__)
    d = a[0]
    root, commit, branch = one(a, "--root"), one(a, "--commit"), one(a, "--branch")
    if not branch:
        branch = default_branch(root)
    if root and commit and (not branch or not resolves(root, branch)):
        sys.exit(f"upstream branch {branch or '(origin/HEAD, origin/main, origin/master)'} not found in {root}: fetch it or pass --branch")
    min_sev = SEV.index(one(a, "--min-severity", "LOW"))
    res_path = os.path.join(d, "result.json")
    data = json.load(open(res_path))

    pr_files = []  # (repo, number, title, files)
    for spec in multi(a, "--prs"):
        repo, author = spec.split(":")
        prs = json.loads(run(["gh", "pr", "list", "-R", repo, "--author", author, "--state", "open", "--limit", "200",
                              "--json", "number,title,files"]) or "[]")
        pr_files += [(repo, p["number"], p["title"], [f["path"] for f in p.get("files") or []]) for p in prs]
    issue_repos = multi(a, "--issues")
    issue_cache = {}

    for f in data.get("confirmed", []):
        if f.get("severity") in SEV and SEV.index(f["severity"]) > min_sev:
            continue
        path, cls = f["file"], os.path.splitext(os.path.basename(f["file"]))[0]
        marks = []
        if root and commit:
            for line in run(["git", "-C", root, "log", "--format=%h %s", f"{commit}..{branch}", "--", path], check=True).splitlines():
                marks.append(f"touched {line[:90]}")
        for repo, num, title, files in pr_files:
            if any(x == path or x.endswith("/" + os.path.basename(path)) for x in files):
                marks.append(f"PR {repo}#{num} {title[:70]}")
        # a short generic class name (Email, Rights) matches hundreds of titles: search only distinctive ones
        for repo in (issue_repos if len(cls) >= 10 else []):
            key = (repo, cls)
            if key not in issue_cache:
                issue_cache[key] = json.loads(run(["gh", "issue", "list", "-R", repo, "--state", "all", "--limit", "8",
                                                   "--search", f"{cls} in:title", "--json", "number,state,title"]) or "[]")
            marks += [f"issue {repo}#{i['number']} {i['state']} {i['title'][:70]}" for i in issue_cache[key]]
        f["upstream"] = marks

    json.dump(data, open(res_path, "w"), indent=1)

    rp = os.path.join(d, "report.md")
    if os.path.exists(rp):
        rows = open(rp).read().split("\n")
        by_id = {f.get("id"): f for f in data.get("confirmed", [])}
        for i, row in enumerate(rows):
            m = re.match(r"^\| ([A-Z]\d{2}[a-z]?-B\d+) \|", row)
            if m and m.group(1) in by_id and "upstream" in by_id[m.group(1)] and row.rstrip().endswith("| |"):
                ups = by_id[m.group(1)]["upstream"]
                cell = "candidates: " + "; ".join(u.replace("|", "/") for u in ups[:3]) if ups else "none found"
                rows[i] = row.rstrip()[:-2] + f"| {cell} |"
        open(rp, "w").write("\n".join(rows))

    hits = [(f.get("id"), f["severity"], f["upstream"]) for f in data.get("confirmed", []) if f.get("upstream")]
    print(json.dumps({"checked": sum(1 for f in data.get("confirmed", []) if "upstream" in f), "with_candidates": hits}, indent=1))


if __name__ == "__main__":
    main()
