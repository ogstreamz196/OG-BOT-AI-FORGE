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

    def test_named_files_come_first(self):
        repo = tempfile.mkdtemp()
        os.makedirs(os.path.join(repo, "src", "lib"))
        open(os.path.join(repo, "src", "lib", "planner.ts"), "w").close()
        err = {"kind": "idea", "message": "x", "detail": {"files": ["src/lib/planner.ts", "src/lib/missing.ts"]}}
        self.assertEqual(osr.pick_files(repo, err)[0], "src/lib/planner.ts")

    def test_failed_comment(self):
        self.assertTrue(osr.task_comment({"status": "failed", "reason": "checks failed"}).startswith("FAILED"))
        self.assertTrue(osr.task_comment({"status": "needs_owner", "reason": "no model"}).startswith("BLOCKED"))


if __name__ == "__main__":
    unittest.main()
