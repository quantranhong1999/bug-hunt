"""Tests for the bug-hunt helper scripts (standard library only).

Run: python3 -m unittest discover -s tests -v
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SKILL = os.path.join(os.path.dirname(HERE), "skills", "bug-hunt")
SCRIPTS = os.path.join(SKILL, "scripts")
FIXTURE = os.path.join(HERE, "fixtures", "workflow-output.json")
TEMPLATE = os.path.join(SKILL, "references", "plan-template.md")


def script(name, *args, cwd=None):
    r = subprocess.run([sys.executable, "-I", os.path.join(SCRIPTS, name), *args],
                       capture_output=True, text=True, cwd=cwd)
    if r.returncode != 0:
        raise AssertionError(f"{name} failed ({r.returncode}):\n{r.stdout}\n{r.stderr}")
    return r.stdout


def read(path):
    with open(path) as fh:
        return fh.read()


def write(path, text, mode="w"):
    with open(path, mode) as fh:
        fh.write(text)


def git(root, *args):
    subprocess.run(["git", "-C", root, "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", *args], check=True, capture_output=True,
                   env={**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.com",
                        "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.com"})


class Campaign(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.camp = os.path.join(self.tmp, "campaign")
        os.makedirs(self.camp)
        shutil.copy(TEMPLATE, os.path.join(self.camp, "plan.md"))

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def plan(self):
        return read(os.path.join(self.camp, "plan.md"))

    def area(self, *extra):
        return json.loads(script("area.py", FIXTURE, self.camp, "X01", "orders", "--commit", "abc1234",
                                 "--repo-url", "https://example.com/acme/shop", "--usage", "20 agents / 3M / 20 min", *extra))


class AreaTest(Campaign):
    def test_ids_by_severity_then_file(self):
        out = self.area()
        self.assertEqual(out["ids"], ["X01-B01", "X01-B02", "X01-B03"])
        self.assertEqual(out["counts"], {"CRITICAL": 0, "HIGH": 1, "MEDIUM": 1, "LOW": 1})
        result = json.loads(read(os.path.join(out["dir"], "result.json")))
        self.assertEqual([f["severity"] for f in result["confirmed"]], ["HIGH", "MEDIUM", "LOW"])

    def test_no_coverage_result_refused(self):
        outer = json.loads(read(FIXTURE))
        inner = json.loads(outer["result"])
        inner["researched"] = 0
        bad = os.path.join(self.tmp, "no-coverage.json")
        write(bad, json.dumps(dict(outer, result=json.dumps(inner))))
        before = self.plan()
        r = subprocess.run([sys.executable, "-I", os.path.join(SCRIPTS, "area.py"), bad, self.camp, "X01", "orders"],
                           capture_output=True, text=True)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("not reviewed", r.stderr)
        self.assertEqual(self.plan(), before)

    def test_failed_run_refused(self):
        bad = os.path.join(self.tmp, "failed.json")
        before = self.plan()
        for result in ({"started": True, "error": "inventory returned no component"}, {"started": False, "reason": "x"}):
            write(bad, json.dumps(result))
            r = subprocess.run([sys.executable, "-I", os.path.join(SCRIPTS, "area.py"), bad, self.camp, "X01", "orders"],
                               capture_output=True, text=True)
            self.assertNotEqual(r.returncode, 0, result)
            self.assertIn("did not complete", r.stderr)
        self.assertEqual(self.plan(), before)

    def test_tracker_row_index_and_log(self):
        self.area()
        plan = self.plan()
        row = next(line for line in plan.splitlines() if line.startswith("| X01 |"))
        cells = [c.strip() for c in row.split("|")]
        self.assertIn("hunted", cells)
        self.assertIn("`abc1234`", cells)
        self.assertIn("0/1/1/1", cells)
        self.assertIn("20 agents / 3M / 20 min", cells)
        self.assertIn("| X01-B01 | Retry after a timeout writes the order row twice | HIGH | `src/orders/OrderStore.java:212` | open |", plan)
        log = plan.split("## Log", 1)[1]
        self.assertIn("X01 hunted at `abc1234`: 3 confirmed (0/1/1/1)", log)
        self.assertIn("- X01: 1 not reached", plan)

    def test_log_line_stays_in_log_section(self):
        write(os.path.join(self.camp, "plan.md"), "\n## Stop summary\n\nStopped.\n", "a")
        self.area()
        plan = self.plan()
        log = plan.split("## Log", 1)[1].split("## Stop summary", 1)[0]
        self.assertIn("X01 hunted at", log)
        self.assertTrue(plan.rstrip().endswith("Stopped."))

    def test_columns_found_by_header(self):
        plan = self.plan().replace(
            "| Area | Paths | Files | Lines | Status | Commit | Effort | Estimate | Confirmed (C/H/M/L) | Actual |\n|---|---|---|---|---|---|---|---|---|---|\n| X01 | `path/one`, `path/two` | 0 | 0 | planned | | medium | | | |",
            "| Area | Scope | Files | Lines | Added 60d | Status | Commit | Effort | Estimate | Confirmed (C/H/M/L) | Actual (agents / tokens) |\n|---|---|---|---|---|---|---|---|---|---|---|\n| X01 | `src` | 3 | 300 | 10 | planned | | medium | 1M | | |")
        write(os.path.join(self.camp, "plan.md"), plan)
        self.area()
        row = next(line for line in self.plan().splitlines() if line.startswith("| X01 |"))
        cells = [c.strip() for c in row.split("|")]
        self.assertEqual(cells[6], "hunted")
        self.assertEqual(cells[7], "`abc1234`")
        self.assertEqual(cells[5], "10")  # untouched
        self.assertEqual(cells[10], "0/1/1/1")

    def test_similar_header_is_not_mistaken_for_status(self):
        plan = self.plan().replace("| Area | Paths |", "| Area | Status notes | Paths |").replace(
            "|---|---|---|---|---|---|---|---|---|---|\n| X01 | `path/one`", "|---|---|---|---|---|---|---|---|---|---|---|\n| X01 | keep me | `path/one`")
        write(os.path.join(self.camp, "plan.md"), plan)
        self.area()
        row = next(line for line in self.plan().splitlines() if line.startswith("| X01 |"))
        cells = [c.strip() for c in row.split("|")]
        self.assertEqual(cells[2], "keep me")
        self.assertEqual(cells[6], "hunted")

    def test_overlaps_flagged(self):
        out = self.area()
        self.assertEqual(out["possible_same_area_overlaps"], [["X01-B01", "X01-B03"]])

    def test_second_run_continues_numbers(self):
        self.area()
        out = self.area()
        self.assertEqual(out["ids"], ["X01-B04", "X01-B05", "X01-B06"])

    def test_report_and_issue_drafts(self):
        out = self.area()
        report = read(os.path.join(out["dir"], "report.md"))
        self.assertIn("mode codebase, effort medium", report)
        self.assertIn("| X01-B01 | Retry after a timeout writes the order row twice | HIGH | integrity | `src/orders/OrderStore.java:212` | `4be1c0d` | 2/2 | |", report)
        draft = read(os.path.join(out["dir"], "issues", "X01-B01.md"))
        for part in ("# Retry after a timeout writes the order row twice", "## What happens", "## How to reproduce",
                     "**Expected:** 1 row.", "**Actual:** 2 rows.", "## Why", "## Suggested fix", "## Test",
                     "[`src/orders/OrderStore.java:212`](https://example.com/acme/shop/blob/abc1234/src/orders/OrderStore.java#L212)"):
            self.assertIn(part, draft)
        self.assertIn("Found by a static [bug hunt](https://github.com/quantranhong1999/bug-hunt) and confirmed by a review panel (2/2 votes)", draft)
        derived = read(os.path.join(out["dir"], "issues", "X01-B02.md"))
        self.assertIn("(derived from the trigger; check before filing)", derived)


class IssuesTest(unittest.TestCase):
    def test_report_severity_overrides(self):
        tmp = tempfile.mkdtemp()
        try:
            data = json.loads(json.loads(read(FIXTURE))["result"])
            res = os.path.join(tmp, "result.json")
            write(res, json.dumps(data))
            rep = os.path.join(tmp, "report.md")
            write(rep, "| T01-B07 | Cache | LOW (panel: MEDIUM) | integrity | `src/cache/NameCache.java:88` | | 2/2 | |\n")
            script("issues.py", res, os.path.join(tmp, "issues"), "--report", rep, "--area", "T01")
            draft = read(os.path.join(tmp, "issues", "T01-B07.md"))
            self.assertIn("**Severity:** Low", draft)
            self.assertTrue(os.path.exists(os.path.join(tmp, "issues", "T01-B02.md")))
        finally:
            shutil.rmtree(tmp)


    def test_same_file_name_in_two_directories(self):
        tmp = tempfile.mkdtemp()
        try:
            data = json.loads(json.loads(read(FIXTURE))["result"])
            data["confirmed"][0]["file"], data["confirmed"][0]["line"] = "src/orders/index.ts", 24
            data["confirmed"][1]["file"], data["confirmed"][1]["line"] = "src/cache/index.ts", 24
            res = os.path.join(tmp, "result.json")
            write(res, json.dumps(data))
            rep = os.path.join(tmp, "report.md")
            write(rep, "| T01-B01 | a | HIGH | x | `src/orders/index.ts:24` | | 2/2 | |\n"
                       "| T01-B02 | b | LOW | x | `src/cache/index.ts:24` | | 2/2 | |\n")
            script("issues.py", res, os.path.join(tmp, "issues"), "--report", rep, "--area", "T01")
            self.assertIn(data["confirmed"][0]["title"], read(os.path.join(tmp, "issues", "T01-B01.md")))
            self.assertIn(data["confirmed"][1]["title"], read(os.path.join(tmp, "issues", "T01-B02.md")))
        finally:
            shutil.rmtree(tmp)


    def test_result_id_wins_over_report_row(self):
        tmp = tempfile.mkdtemp()
        try:
            data = json.loads(json.loads(read(FIXTURE))["result"])
            data["confirmed"] = [dict(data["confirmed"][1], id="T01-B05")]
            res = os.path.join(tmp, "result.json")
            write(res, json.dumps(data))
            rep = os.path.join(tmp, "report.md")
            write(rep, "| T01-B09 | stale | LOW | x | `src/orders/OrderStore.java:212` | | 2/2 | |\n")
            script("issues.py", res, os.path.join(tmp, "issues"), "--report", rep, "--area", "T01")
            self.assertEqual(os.listdir(os.path.join(tmp, "issues")), ["T01-B05.md"])
            self.assertIn("**Severity:** High", read(os.path.join(tmp, "issues", "T01-B05.md")))
        finally:
            shutil.rmtree(tmp)


    def test_two_findings_on_one_line_and_severity_column(self):
        tmp = tempfile.mkdtemp()
        try:
            data = json.loads(json.loads(read(FIXTURE))["result"])
            a, b = dict(data["confirmed"][0]), dict(data["confirmed"][2])
            a.update(file="src/p.py", line=14, title="HIGH priority jobs starve normal jobs", severity="MEDIUM")
            b.update(file="src/p.py", line=14, title="Page count drops the last page", severity="LOW")
            data["confirmed"] = [a, b]
            res = os.path.join(tmp, "result.json")
            write(res, json.dumps(data))
            rep = os.path.join(tmp, "report.md")
            write(rep, "| X09-B02 | Page count drops the last page | LOW | logic | `src/p.py:14` | | 2/2 | |\n"
                       "| X09-B01 | HIGH priority jobs starve normal jobs | MEDIUM | logic | `src/p.py:14` | | 2/2 | |\n")
            script("issues.py", res, os.path.join(tmp, "issues"), "--report", rep, "--area", "X09")
            self.assertIn("HIGH priority jobs", read(os.path.join(tmp, "issues", "X09-B01.md")))
            self.assertIn("**Severity:** Medium", read(os.path.join(tmp, "issues", "X09-B01.md")))
            self.assertIn("Page count drops", read(os.path.join(tmp, "issues", "X09-B02.md")))
        finally:
            shutil.rmtree(tmp)


    def run_issues(self, confirmed, report):
        tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, tmp)
        data = json.loads(json.loads(read(FIXTURE))["result"])
        data["confirmed"] = confirmed
        res = os.path.join(tmp, "result.json")
        write(res, json.dumps(data))
        rep = os.path.join(tmp, "report.md")
        write(rep, report)
        r = subprocess.run([sys.executable, "-I", os.path.join(SCRIPTS, "issues.py"), res, os.path.join(tmp, "issues"),
                            "--report", rep, "--area", "X01"], capture_output=True, text=True)
        return r, os.path.join(tmp, "issues")

    def base(self):
        return json.loads(json.loads(read(FIXTURE))["result"])["confirmed"]

    def test_invalid_id_refused(self):
        f = dict(self.base()[0], id="../../evil")
        r, out = self.run_issues([f], "")
        self.assertNotEqual(r.returncode, 0)
        self.assertFalse(os.path.exists(out) and os.listdir(out))

    def test_fallback_numbers_skip_stable_ids(self):
        a, b = self.base()[0], dict(self.base()[1], id="X01-B01")
        r, out = self.run_issues([a, b], "")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(sorted(os.listdir(out)), ["X01-B01.md", "X01-B02.md"])
        self.assertIn(b["title"], read(os.path.join(out, "X01-B01.md")))

    def test_pipe_in_title_keeps_severity_column(self):
        f = dict(self.base()[1], title="a || b fails", severity="HIGH")
        r, out = self.run_issues([f], "| X01-B07 | a \\|\\| b fails | LOW | logic | `src/orders/OrderStore.java:212` | | 2/2 | |\n")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("**Severity:** Low", read(os.path.join(out, "X01-B07.md")))


    def test_location_from_where_column_not_title(self):
        f = dict(self.base()[1])
        title = "Caller at `src/other/Caller.java:5` passes a bad size"
        f["title"] = title
        r, out = self.run_issues([f], f"| X01-B09 | {title} | LOW | logic | `{f['file']}:{f['line']}` | | 2/2 | |\n")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(os.listdir(out), ["X01-B09.md"])


class UpstreamTest(Campaign):
    def make_repos(self):
        origin = os.path.join(self.tmp, "origin")
        os.makedirs(os.path.join(origin, "src", "orders"))
        git(origin, "init", "-q", "-b", "trunk")
        path = os.path.join(origin, "src", "orders", "OrderStore.java")
        write(path, "class OrderStore {}\n")
        git(origin, "add", "-A")
        git(origin, "commit", "-q", "-m", "initial")
        base = subprocess.run(["git", "-C", origin, "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
        write(path, "// idempotent insert\n", "a")
        git(origin, "commit", "-q", "-am", "Make order insert idempotent")
        clone = os.path.join(self.tmp, "clone")
        subprocess.run(["git", "clone", "-q", origin, clone], check=True, capture_output=True)
        return clone, base

    def test_stale_origin_head_falls_back(self):
        clone, base = self.make_repos()
        # origin/HEAD names a deleted branch; origin/main exists
        git(clone, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/gone")
        git(clone, "update-ref", "refs/remotes/origin/main", "refs/remotes/origin/trunk")
        git(clone, "update-ref", "-d", "refs/remotes/origin/trunk")
        out = self.area("--root", clone)
        summary = json.loads(script("upstream.py", out["dir"], "--root", clone, "--commit", base))
        self.assertIn("X01-B01", {h[0] for h in summary["with_candidates"]})

    def test_missing_branch_fails_loudly(self):
        clone, base = self.make_repos()
        out = self.area("--root", clone)
        r = subprocess.run([sys.executable, "-I", os.path.join(SCRIPTS, "upstream.py"), out["dir"], "--root", clone,
                            "--commit", base, "--branch", "origin/nope"], capture_output=True, text=True)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("origin/nope not found", r.stderr)
        self.assertNotIn("none found", read(os.path.join(out["dir"], "report.md")))

    def test_marks_commits_touching_the_file(self):
        clone, base = self.make_repos()
        out = self.area("--root", clone)
        # no --branch: the remote's default branch (origin/HEAD -> origin/trunk) is used
        summary = json.loads(script("upstream.py", out["dir"], "--root", clone, "--commit", base))
        self.assertEqual(summary["checked"], 3)
        hits = {h[0]: h[2] for h in summary["with_candidates"]}
        self.assertIn("X01-B01", hits)
        self.assertTrue(any("Make order insert idempotent" in m for m in hits["X01-B01"]))
        self.assertNotIn("X01-B02", hits)
        report = read(os.path.join(out["dir"], "report.md"))
        self.assertIn("candidates: touched", report)
        self.assertIn("| none found |", report)


if __name__ == "__main__":
    unittest.main()
