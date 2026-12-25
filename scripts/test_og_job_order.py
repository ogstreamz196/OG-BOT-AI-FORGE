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
        self.assertEqual(self.q._load(a["id"])["photos"], [])  # dropped once handed over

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

    def test_a_stop_is_never_undone_by_a_late_update(self):
        self.book.update({"id": "job-eeee", "kind": "print", "title": "car", "seq": 1})
        self.book.stop("job-eeee")
        self.book.update({"id": "job-eeee", "seq": 9})
        self.assertEqual(self.state("job-eeee"), "stopped")


if __name__ == "__main__":
    unittest.main()
