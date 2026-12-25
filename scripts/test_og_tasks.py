"""Self-test for OG BOT's GitHub tasks (kit 1.9.34):  python -m unittest scripts/test_og_tasks.py"""
import importlib.util, os, tempfile, unittest

spec = importlib.util.spec_from_file_location("osr_t", os.path.join(os.path.dirname(__file__), "og_self_repair.py"))
osr = importlib.util.module_from_spec(spec); spec.loader.exec_module(osr)


def issue(**over):
    i = {"number": 7, "state": "open", "title": "Add a helper", "user": {"login": "ogstreamz196"},
         "labels": [{"name": "ogbot-task"}], "body": "Do it.\nFile: `src/lib/planner.ts`, ../etc/passwd, scripts/x.py"}
    i.update(over)
    return i


class TaskTests(unittest.TestCase):
    def test_only_the_owners_open_labelled_issues(self):
        t = osr.task_from_issue(issue(), "ogstreamz196")
        self.assertEqual((t["fingerprint"], t["kind"], t["detail"]["issue"]), ("gh-7", "idea", 7))
        self.assertEqual(t["detail"]["files"], ["src/lib/planner.ts"])  # only files OG BOT may change
        self.assertIsNone(osr.task_from_issue(issue(user={"login": "stranger"}), "ogstreamz196"))
        self.assertIsNone(osr.task_from_issue(issue(labels=[]), "ogstreamz196"))
        self.assertIsNone(osr.task_from_issue(issue(state="closed"), "ogstreamz196"))
        self.assertIsNone(osr.task_from_issue(issue(pull_request={}), "ogstreamz196"))

    def test_pull_and_report(self):
        here = tempfile.mkdtemp()
        r = osr.SelfRepair(here, here, {"repo": "ogstreamz196/OG-BOT-AI-FORGE"}, lambda *_: None)
        self.assertEqual(r.pull_tasks(fetch=lambda: [issue(), issue(number=8, user={"login": "x"})]), 1)
        self.assertEqual(r.pull_tasks(fetch=lambda: self.fail("asked again within 10 minutes")), 0)
        self.assertTrue(r.waiting())
        posted = []
        rec = {"status": "pushed_branch", "branch": "ogbot/autofix-gh-7", "commit": "abc1234", "summary": "added it",
               "steps": ["looking at src/lib/planner.ts"], "started": 0, "finished": 300}
        r.report_task(r.errors["gh-7"], rec, post=lambda path, body: posted.append((path, body["body"])))
        self.assertEqual(posted[0][0], "/issues/7/comments")
        self.assertIn("DONE", posted[0][1])
        self.assertIn("ogbot/autofix-gh-7", posted[0][1])
        self.assertIn("Took 5 min", posted[0][1])
        r.report_task({"fingerprint": "abc", "detail": {}}, rec, post=lambda *a: self.fail("errors aren't GitHub tasks"))

    def test_owner_tasks_go_before_old_error_reports(self):
        errors = {
            "old": {"fingerprint": "old", "status": "new", "first_seen": 100, "detail": {}},
            "gh-37": {"fingerprint": "gh-37", "status": "new", "first_seen": 900, "detail": {"source": "github", "issue": 37}},
            "gh-36": {"fingerprint": "gh-36", "status": "new", "first_seen": 800, "detail": {"source": "github", "issue": 36}},
            "done": {"fingerprint": "done", "status": "fixed", "first_seen": 1, "detail": {}},
            "older": {"fingerprint": "older", "status": "new", "first_seen": 50, "detail": {}},
        }
        self.assertEqual([e["fingerprint"] for e in osr.next_jobs(errors)], ["gh-36", "gh-37", "older", "old"])

    def test_named_files_come_first(self):
        repo = tempfile.mkdtemp()
        os.makedirs(os.path.join(repo, "src", "lib"))
        open(os.path.join(repo, "src", "lib", "planner.ts"), "w").close()
        err = {"kind": "idea", "message": "x", "detail": {"files": ["src/lib/planner.ts", "src/lib/missing.ts"]}}
        self.assertEqual(osr.pick_files(repo, err)[0], "src/lib/planner.ts")

    def test_failed_comment(self):
        self.assertTrue(osr.task_comment({"status": "failed", "reason": "checks failed"}).startswith("FAILED"))
        self.assertTrue(osr.task_comment({"status": "needs_owner", "reason": "no model"}).startswith("BLOCKED"))

    def test_pasted_key_is_checked_saved_and_never_echoed(self):
        here = tempfile.mkdtemp()
        cfg_path = os.path.join(here, "og-drive.json")
        with open(cfg_path, "w") as f:
            f.write('{"drive_key": "k", "remote": true}')
        cfg = {"repo": "ogstreamz196/OG-BOT-AI-FORGE"}
        r = osr.SelfRepair(here, here, cfg, lambda *_: None)
        key = "github_pat_" + "A1b2" * 20
        self.assertEqual(r.set_key("hello", cfg_path, check=lambda t: self.fail("not a token"))[0], 400)
        self.assertEqual(r.set_key(key, cfg_path, check=lambda t: "rejected")[0], 400)
        code, out = r.set_key(key, cfg_path, check=lambda t: "no_repo")
        self.assertEqual(code, 400)
        self.assertIn("OG-BOT-AI-FORGE", out["error"])
        self.assertNotIn("github_token", cfg)
        code, out = r.set_key("  " + key + "\n", cfg_path, check=lambda t: "ok")
        self.assertEqual((code, out), (200, {"ok": True, "saved": True, "checked": True}))
        self.assertNotIn(key, repr(out))
        import json
        saved = json.load(open(cfg_path))
        self.assertEqual((saved["github_token"], saved["drive_key"]), (key, "k"))  # pairing kept
        self.assertEqual(cfg["github_token"], key)  # used at once, no restart
        self.assertTrue(r.readiness()["token"])
        code, out = r.set_key("", cfg_path)  # remove
        self.assertEqual((code, out["saved"]), (200, False))
        self.assertNotIn("github_token", json.load(open(cfg_path)))
        self.assertNotIn("github_token", cfg)


if __name__ == "__main__":
    unittest.main()
