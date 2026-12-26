"""Jobs are never lost, made twice or brought back (Forge #46, kit 1.9.47):  python -m unittest scripts/test_og_job_order.py

Synthetic only: fake ComfyUI, fake Pocket, no real jobs or model calls.
"""
import base64
import importlib.util
import os
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)


def load(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(HERE, name + ".py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


ogq, ogj = load("og_queue"), load("og_jobs")
import og_print  # noqa: E402

PNG = base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"0" * 32).decode()


def print_job(title="3D print"):
    return {"kind": "print", "title": title, "session": None,
            "photos": [{"name": "og-print-abc123-front.png", "png": PNG}],
            "make": {"photos": [{"id": "front", "file": "og-print-abc123-front.png", "cut": "og-print-abc123-front-cut.png",
                                 "label": "Front"}],
                     "cutout": {"1": {}}, "shapes": [[{"1": {}}]], "height_mm": 100, "printer": "h3c"}}


class FakePocket:
    """A Pocket print desk behind a flaky Wi-Fi: it can take a job and then lose the answer on the way back."""

    def __init__(self):
        self.desk = og_print.PrintDesk(tempfile.mkdtemp(), tempfile.mkdtemp(), lambda *_: None)
        self.started = []
        self.desk.python = __file__  # "ComfyUI is installed"
        self.desk._make = lambda jid, *a: self.started.append(jid)
        self.drop_answer = 0

    def send(self, job, where):
        """What inbox_send does: post the plan with the job's id as `request`."""
        code, answer = self.desk.start({"make": job["make"], "request": job["id"]})
        if code != 200:
            raise RuntimeError(answer.get("error"))
        if self.drop_answer:
            self.drop_answer -= 1
            raise TimeoutError("the answer was lost on the way back")
        return answer["id"]


class QueueHandOver(unittest.TestCase):
    def setUp(self):
        self.q = ogq.JobQueue(tempfile.mkdtemp(), log=lambda *_: None)
        self.pocket = FakePocket()

    def test_a_lost_answer_does_not_make_the_print_twice(self):
        self.q.add(print_job())
        self.pocket.drop_answer = 1
        self.assertEqual(self.q.tick(lambda: "pocket", self.pocket.send), "retry")
        self.assertEqual(self.q.tick(lambda: "pocket", self.pocket.send), "sent")
        self.assertEqual(len(set(self.pocket.started)), 1)  # one print, not two
        sent = self.q.list()[0]
        self.assertEqual(sent["state"], "sent")
        self.assertEqual(sent["print_id"], self.pocket.started[0])  # the queue points at the print that's being made

    def test_every_answer_lost_still_makes_it_once(self):
        self.q.add(print_job())
        self.pocket.drop_answer = 3
        for _ in range(3):
            self.q.tick(lambda: "pocket", self.pocket.send)
        self.assertEqual(len(self.pocket.started), 1)

    def test_a_job_that_failed_keeps_its_photos_and_can_be_tried_again(self):
        a = self.q.add(print_job())[1]

        def boom(j, w):
            raise RuntimeError("Pocket said no")
        for _ in range(3):
            self.q.tick(lambda: "pocket", boom)
        self.assertEqual(self.q.list()[0]["state"], "failed")
        self.assertEqual(len(self.q._load(a["id"])["photos"]), 1)  # kept, so it can go again
        code, again = self.q.retry(a["id"])
        self.assertEqual((code, again["state"], again["position"]), (200, "waiting", 1))
        self.assertEqual(self.q.tick(lambda: "pocket", self.pocket.send), "sent")
        self.assertEqual(len(self.q._load(a["id"])["photos"]), 1)  # kept until it's finished: an undock can cut it off
        self.q.settle(a["id"], "done")
        self.assertEqual(self.q._load(a["id"])["photos"], [])

    def test_only_a_failed_job_can_be_tried_again(self):
        a = self.q.add(print_job())[1]
        self.assertEqual(self.q.retry(a["id"])[0], 409)
        self.assertEqual(self.q.retry("20261225-000000-abcdef")[0], 404)
        self.assertEqual(self.q.retry("../../etc")[0], 404)

    def test_a_hand_over_cut_off_by_a_restart_is_sent_again_once(self):
        a = self.q.add(print_job())[1]
        self.pocket.send({**self.q._load(a["id"]), "id": a["id"]}, "pocket")  # the Pocket took it...
        j = self.q._load(a["id"])
        self.q._save({**j, "state": "sending"})  # ...and the Intel restarted before it heard back
        q2 = ogq.JobQueue(self.q.dir[:-len("/queue")], log=lambda *_: None)
        self.assertEqual(q2.tick(lambda: "pocket", self.pocket.send), "sent")
        self.assertEqual(len(self.pocket.started), 1)


class PrintDeskRequests(unittest.TestCase):
    def test_the_same_request_gets_the_same_print_even_after_a_restart(self):
        p = FakePocket()
        root = p.desk.root
        first = p.desk.start({"make": print_job()["make"], "request": "20261225-070000-abcdef"})
        os.makedirs(os.path.join(p.desk.out, first[1]["id"]))
        with open(os.path.join(p.desk.out, first[1]["id"], "report.json"), "w") as f:
            f.write("{}")  # it finished before the restart
        d2 = og_print.PrintDesk(tempfile.mkdtemp(), root, lambda *_: None)
        d2.python = __file__
        d2._make = lambda jid, *a: self.fail("started twice")
        again = d2.start({"make": print_job()["make"], "request": "20261225-070000-abcdef"})
        self.assertEqual(again[1]["id"], first[1]["id"])
        self.assertTrue(again[1]["repeat"])

    def test_a_different_or_odd_request_id_is_a_new_job(self):
        p = FakePocket()
        p.desk.start({"make": print_job()["make"], "request": "20261225-070000-abcdef"})
        p.desk.jobs = {}  # first one finished
        p.desk.start({"make": print_job()["make"], "request": "not-a-queue-id"})
        self.assertEqual(len(p.started), 2)


class PrintDeskReceiptFailures(unittest.TestCase):
    """Forge #54: no receipt without work, no work without a receipt (failure injection, synthetic only)."""
    REQ = "20261225-080000-abcdef"

    def test_a_receipt_that_cannot_be_saved_refuses_the_job(self):
        p = FakePocket()
        def broken():
            raise OSError("disk full")
        p.desk._save_requests = broken
        code, _ = p.desk.start({"make": print_job()["make"], "request": self.REQ})
        self.assertEqual(code, 503)
        self.assertEqual((p.started, p.desk.jobs, p.desk.requests), ([], {}, {}))

    def test_work_that_cannot_start_leaves_no_receipt(self):
        p = FakePocket()
        def no_thread(t):
            raise RuntimeError("can't start new thread")
        p.desk._start_worker = no_thread
        self.assertEqual(p.desk.start({"make": print_job()["make"], "request": self.REQ})[0], 503)
        self.assertEqual((p.desk.jobs, p.desk.requests), ({}, {}))
        p.desk._start_worker = lambda t: t.start()
        code, ans = p.desk.start({"make": print_job()["make"], "request": self.REQ})  # the Intel sends it again
        self.assertEqual((code, ans.get("repeat")), (200, None))
        self.assertEqual(len(p.started), 1)

    def test_a_receipt_for_work_lost_in_a_restart_is_taken_again(self):
        p = FakePocket()
        first = p.desk.start({"make": print_job()["make"], "request": self.REQ})[1]["id"]
        d2 = og_print.PrintDesk(tempfile.mkdtemp(), p.desk.root, lambda *_: None)
        d2.python, started = __file__, []
        d2._make = lambda jid, *a: started.append(jid)
        code, ans = d2.start({"make": print_job()["make"], "request": self.REQ})
        self.assertEqual(code, 200)
        self.assertNotEqual(ans["id"], first)
        self.assertEqual(len(started), 1)
        self.assertEqual(d2.requests[self.REQ], ans["id"])


class JobBookOrder(unittest.TestCase):
    def setUp(self):
        self.asked = []

        def comfy(path, body=None):
            if body is not None:
                self.asked.append((path, body))
            return {}
        self.book = ogj.JobBook(tempfile.mkdtemp(), lambda: "pocket", comfy, log=lambda *_: None)

    def state(self, sid):
        return self.book.jobs[sid]["state"]

    def test_a_late_check_in_never_opens_a_finished_job(self):
        self.book.update({"id": "job-aaaa", "kind": "print", "title": "car", "seq": 1})
        self.book.update({"id": "job-aaaa", "state": "done", "seq": 3})
        self.book.update({"id": "job-aaaa", "step": "Checking", "seq": 2})  # the 30 s check-in, sent before "done"
        self.assertEqual(self.state("job-aaaa"), "done")

    def test_newer_messages_still_move_a_job_on(self):
        self.book.update({"id": "job-bbbb", "kind": "build", "title": "site", "seq": 1})
        self.book.update({"id": "job-bbbb", "state": "interrupted", "seq": 2})
        self.book.update({"id": "job-bbbb", "seq": 3})  # the studio came back
        self.assertEqual(self.state("job-bbbb"), "running")
        self.book.update({"id": "job-bbbb", "state": "failed", "error": "tsc", "seq": 4})
        self.assertEqual(self.state("job-bbbb"), "failed")

    def test_an_older_page_cannot_reopen_a_finished_job(self):
        self.book.update({"id": "job-cccc", "kind": "print", "title": "car"})
        self.book.update({"id": "job-cccc", "state": "done"})
        self.book.update({"id": "job-cccc"})  # no seq: a page from before kit 1.9.47
        self.assertEqual(self.state("job-cccc"), "done")

    def test_a_render_accepted_after_stop_stays_stopped_and_is_cancelled(self):
        self.book.queued({"id": "job-dddd", "kind": "video", "title": "song", "total": 3}, "p1")
        self.book.stop("job-dddd")
        self.asked.clear()
        self.book.queued({"id": "job-dddd", "kind": "video", "title": "song", "total": 3}, "p2")  # arrived late
        self.assertEqual(self.state("job-dddd"), "stopped")
        self.assertEqual(self.book.jobs["job-dddd"]["runs"]["p2"]["state"], "stopped")
        self.assertIn(("/queue", {"delete": ["p2"]}), self.asked)

    def test_a_newer_numbered_update_cannot_reopen_a_finished_job(self):
        self.book.update({"id": "job-ffff", "kind": "print", "title": "car", "seq": 1})
        self.book.update({"id": "job-ffff", "state": "failed", "error": "x", "seq": 2})
        self.book.update({"id": "job-ffff", "step": "again", "seq": 3})
        self.assertEqual(self.state("job-ffff"), "failed")
        self.book.update({"id": "job-ffff", "print": "20261225-080000-abcdef", "seq": 4})
        self.assertEqual(self.book.jobs["job-ffff"]["print"], "20261225-080000-abcdef")  # it can still name the model

    def test_a_late_render_after_done_or_failed_is_cancelled(self):
        for end in ("done", "failed"):
            sid = "job-late-" + end
            self.book.update({"id": sid, "kind": "image", "title": "fox", "seq": 1})
            self.book.update({"id": sid, "state": end, "seq": 2})
            self.asked.clear()
            self.book.queued({"id": sid, "kind": "image", "title": "fox"}, "p-" + end)
            self.assertEqual(self.state(sid), end)
            self.assertIn(("/queue", {"delete": ["p-" + end]}), self.asked)

    def test_checks_open_a_job_only_as_a_new_attempt(self):
        sid = "job-gggg"
        self.book.update({"id": sid, "kind": "print", "title": "car", "seq": 1})
        self.book.checking(sid, "20261225-080000-aaaaaa", "print")
        self.book.jobs[sid]["checking"] = None
        self.book.update({"id": sid, "state": "done", "seq": 2})
        self.book.checking(sid, "20261225-080000-aaaaaa", "print")  # the same check, late
        self.assertEqual(self.state(sid), "done")
        self.book.checking(sid, "20261225-080000-bbbbbb", "print")  # not a colours step
        self.assertEqual(self.state(sid), "done")
        self.book.checking(sid, "20261225-080000-cccccc", "styled")  # colours later: a new attempt
        self.assertEqual(self.state(sid), "running")

    def test_nothing_opens_a_stopped_job_and_interrupted_can_resume(self):
        self.book.update({"id": "job-hhhh", "kind": "print", "title": "car", "seq": 1})
        self.book.stop("job-hhhh")
        self.book.checking("job-hhhh", "20261225-080000-dddddd", "styled")
        self.assertEqual(self.state("job-hhhh"), "stopped")
        self.book.update({"id": "job-iiii", "kind": "build", "title": "site", "seq": 1})
        self.book.update({"id": "job-iiii", "state": "interrupted", "seq": 2})
        self.book.checking("job-iiii", "20261225-080000-eeeeee", "print")
        self.assertEqual(self.state("job-iiii"), "running")

    def test_a_stop_is_never_undone_by_a_late_update(self):
        self.book.update({"id": "job-eeee", "kind": "print", "title": "car", "seq": 1})
        self.book.stop("job-eeee")
        self.book.update({"id": "job-eeee", "seq": 9})
        self.assertEqual(self.state("job-eeee"), "stopped")


if __name__ == "__main__":
    unittest.main()


class QueuedPrintHistory(unittest.TestCase):
    """Forge #49: a print queued on the Intel shows in the Pocket's job history and finishes there."""

    def setUp(self):
        self.now = [1000.0]
        self.report = {}
        desk = type("Desk", (), {"job": lambda _s, jid: self.report.get(jid)})()
        self.book = ogj.JobBook(tempfile.mkdtemp(), lambda: "pocket", lambda *_: {}, desk=lambda: desk,
                                clock=lambda: self.now[0], log=lambda *_: None)

    def test_a_handed_over_print_opens_its_entry_and_finishes_done(self):
        self.book.received("job-queued1", "3D print, 120 mm", {"height_mm": 120, "printer": "h3c"})
        j = self.book.jobs["job-queued1"]
        self.assertEqual((j["kind"], j["state"], j["led"], j["machine"]), ("print", "running", False, "pocket"))
        self.assertEqual(j["meta"], {"height_mm": 120, "printer": "h3c"})
        self.book.checking("job-queued1", "20261225-120000-abcdef", "print")
        self.report["20261225-120000-abcdef"] = {"state": "running", "step": "Building try 1"}
        self.book.tick()
        self.assertEqual(self.book.jobs["job-queued1"]["state"], "running")
        self.report["20261225-120000-abcdef"] = {"state": "done", "report": {"ok": True}}
        self.book.tick()
        self.assertEqual(self.book.jobs["job-queued1"]["state"], "done")
        self.assertEqual(self.book.jobs["job-queued1"]["print"], "20261225-120000-abcdef")

    def test_a_failed_check_ends_it_failed_with_the_reason(self):
        self.book.received("job-queued2", "3D print", {})
        self.book.checking("job-queued2", "20261225-120000-bbbbbb", "print")
        self.report["20261225-120000-bbbbbb"] = {"state": "done", "report": {"ok": False, "reasons": ["walls too thin"]}}
        self.book.tick()
        self.now[0] += 3600
        self.book.tick()
        self.assertEqual(self.book.jobs["job-queued2"]["state"], "failed")
        self.assertIn("walls too thin", self.book.jobs["job-queued2"]["error"])

    def test_it_never_touches_a_job_that_already_exists(self):
        self.book.update({"id": "job-ledbyme", "kind": "print", "title": "Mine", "seq": 1})
        self.book.received("job-ledbyme", "Other", {"height_mm": 5})
        j = self.book.jobs["job-ledbyme"]
        self.assertEqual((j["title"], j["led"], j["meta"]), ("Mine", True, {}))
        self.book.stop("job-ledbyme")
        self.book.received("job-ledbyme", "Again", {})
        self.assertEqual(self.book.jobs["job-ledbyme"]["state"], "stopped")

    def test_odd_ids_and_odd_meta_are_ignored(self):
        self.book.received("bad id!", "x", {})
        self.book.received("", "x", {})
        self.assertEqual(self.book.jobs, {})
        self.book.received("job-oddmeta", "x" * 500, {"height_mm": True, "printer": {"a": 1}, "evil": "x"})
        j = self.book.jobs["job-oddmeta"]
        self.assertEqual(j["meta"], {})
        self.assertLessEqual(len(j["title"]), 120)

    def test_the_queue_keeps_the_session_the_studio_sends(self):
        body = {**print_job(), "session": "job-fromsite"}
        job, err = ogq.clean_job(body)
        self.assertEqual((err, job["session"]), ("", "job-fromsite"))
