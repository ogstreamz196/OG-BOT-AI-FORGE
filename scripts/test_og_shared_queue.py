"""One job list on two PCs (docs/INTERFACE_CONTRACT.md, part B):  python -m unittest scripts/test_og_shared_queue.py

Synthetic only: two queues in temp folders, a made-up GPU machine, no network, no real jobs.
"""
import base64
import importlib.util
import io
import json
import os
import random
import re
import sys
import tempfile
import unittest
import urllib.error
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)


def load(name):
    spec = importlib.util.spec_from_file_location("shared_" + name, os.path.join(HERE, name + ".py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


ogq, ogj = load("og_queue"), load("og_jobs")
import og_media  # noqa: E402
import og_print  # noqa: E402

PNG = base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"0" * 32).decode()
quiet = lambda *_: None  # noqa: E731


def print_job(**over):
    return {"kind": "print", "title": "3D print", "session": "job-fromsite",
            "photos": [{"name": "og-print-abc123-front.png", "png": PNG}],
            "make": {"photos": [{"id": "front", "file": "og-print-abc123-front.png", "cut": "og-print-abc123-front-cut.png", "label": "Front"}],
                     "cutout": {"1": {}}, "shapes": [[{"1": {}}]], "height_mm": 100, "printer": "h3c"}, **over}


def video_job(**over):
    clip = {"11": {"class_type": "LoadImage", "inputs": {"image": "og-video-abc123-1.png"}}}
    return {"kind": "video", "title": "Car", "photos": [{"name": "og-video-abc123-1.png", "png": PNG}],
            "film": {"cut": 5, "scenes": [{"id": 1, "clip": clip}]}, **over}


def image_job(**over):
    return {"kind": "image", "title": "A fox", "graph": {"3": {"class_type": "KSampler", "inputs": {"seed": 1}, "_meta": {"title": "x"}}}, **over}


def swap(a, b):
    """What the two drive servers do every few seconds."""
    for x, y in ((a, b), (b, a)):
        items = x.news(y.me)
        if items:
            y.copy(json.loads(json.dumps(items)), x.me)
            x.told(y.me, items)


class Two(unittest.TestCase):
    def setUp(self):
        self.dirs = {m: tempfile.mkdtemp() for m in ("intel", "pocket")}
        self.intel, self.pocket = self.open("intel"), self.open("pocket")

    def open(self, me):
        return ogq.JobQueue(self.dirs[me], log=quiet, me=me)

    def state(self, q, jid):
        return (q._load(jid, False) or {}).get("state")

    def send(self, q, pid="20261226-120000-abcdef"):
        return q.tick(lambda: "pocket", lambda j, w: pid)


class SharedList(Two):
    def test_the_other_pc_gets_the_job_with_its_photos_once(self):
        jid = self.intel.add(print_job())[1]["id"]
        news = self.intel.news("pocket")
        self.assertEqual(len(news[0]["photos"]), 1)
        self.assertEqual(self.pocket.copy(news), 1)
        self.assertEqual(len(self.intel.news("pocket")), 1)  # not told yet: it would go again
        self.intel.told("pocket", news)
        self.assertEqual(self.intel.news("pocket"), [])
        self.assertEqual(self.pocket.copy(news), 0)
        self.assertEqual(self.pocket._load(jid)["photos"], self.intel._load(jid)["photos"])
        self.send(self.intel)
        news = self.intel.news("pocket")
        self.assertEqual((news[0]["state"], "photos" in news[0]), ("sent", False))  # only the state changed
        self.pocket.copy(news, "intel")
        self.assertEqual(len(self.pocket._load(jid)["photos"]), 1)  # it keeps its own
        self.assertEqual(self.pocket.news("intel"), [])  # not told back what it just heard

    def test_photos_that_are_missing_are_asked_for(self):
        jid = self.intel.add(print_job())[1]["id"]
        self.intel = self.open("intel")  # restarted: it no longer knows what the other one has
        self.assertNotIn("photos", self.intel.news("pocket")[0])
        swap(self.intel, self.pocket)
        self.assertEqual(self.pocket.tick(lambda: "pocket", lambda j, w: self.fail("no photos yet")), "empty")
        self.assertIn("photos from the other PC", self.pocket.list()[0]["note"])
        swap(self.intel, self.pocket)
        self.assertEqual(len(self.pocket._load(jid)["photos"]), 1)
        self.assertEqual(self.send(self.pocket), "sent")

    def test_a_big_batch_goes_in_parts(self):
        for _ in range(3):
            self.intel.add(print_job())
        with mock.patch.object(ogq, "JOB_MAX", 150):
            news = self.intel.news("pocket")
            self.assertEqual(sum("photos" in j for j in news), 1)
            self.assertEqual(len(news), 1)
            for _ in range(3):
                swap(self.intel, self.pocket)
        self.assertEqual(sum(self.pocket._has(j) for j in self.pocket._all()), 3)

    def test_higher_rev_wins_then_the_later_one(self):
        jid = self.intel.add(print_job())[1]["id"]
        swap(self.intel, self.pocket)
        old = self.intel._load(jid)
        self.pocket.cancel(jid)
        self.assertEqual(self.pocket.copy([old]), 0)
        newer = {**self.pocket._load(jid), "title": "later"}
        newer["updated"] += 1
        self.assertEqual(self.pocket.copy([newer]), 1)
        self.assertEqual(self.pocket.copy([newer]), 0)

    def test_nonsense_from_the_network_is_ignored(self):
        jid = self.intel.add(print_job())[1]["id"]
        good = self.intel._load(jid)
        for bad in (None, "x", {}, {**good, "id": "../../x"}, {**good, "rev": "9"}, {**good, "state": "odd"}, {**good, "kind": "run"},
                    {**good, "make": None}, {**good, "created": "now"}, {**good, "updated": True}):
            self.assertEqual(self.pocket.copy([bad]), 0, bad)
        self.assertEqual(self.pocket.copy("x"), 0)
        self.pocket.copy([{**good, "photos": [{"name": "../evil.png", "png": PNG}]}])
        self.assertFalse(self.pocket._has({"id": jid}))

    def test_tidied_jobs_do_not_come_back(self):
        with mock.patch.object(ogq, "KEEP_DONE", 1):
            a = self.intel.add(print_job())[1]["id"]
            swap(self.intel, self.pocket)
            stale = self.pocket._load(a)  # the Pocket still has it as waiting
            for jid in (a, self.intel.add(print_job())[1]["id"]):
                self.intel.cancel(jid)
                self.intel._tidy()
            self.assertIsNone(self.intel._load(a))
            self.assertEqual(self.intel.copy([stale]), 0)
            self.assertEqual(self.open("intel").copy([stale]), 0)  # also after a restart
            swap(self.intel, self.pocket)
            self.assertIsNone(self.pocket._load(a))  # and it's off the other one too
            again = {**stale, "rev": 99}
            self.assertEqual(self.intel.copy([again]), 1)  # tried again over there since: that's a live job

    def test_both_change_it_while_apart_and_end_up_the_same(self):
        jid = self.intel.add(print_job())[1]["id"]
        swap(self.intel, self.pocket)
        self.intel.cancel(jid)            # the owner cancels on the Intel...
        self.send(self.pocket)            # ...while the Pocket, on its own, has started it
        swap(self.intel, self.pocket)
        swap(self.intel, self.pocket)
        self.assertEqual((self.state(self.intel, jid), self.state(self.pocket, jid)), ("sent", "sent"))  # the truth: it runs


class Starts(Two):
    def test_a_cut_off_job_starts_again_first_in_line_as_a_new_start(self):
        a, b = (self.intel.add(print_job(title=t))[1]["id"] for t in "ab")
        self.send(self.intel)
        run = self.intel.running()
        self.assertEqual([(j["id"], j["request"], j["follow"]) for j in run], [(a, a, "job-fromsite")])
        self.assertTrue(self.intel.settle(a, "cut_off", request=a))
        self.assertFalse(self.intel.settle(a, "cut_off", request=a))  # reported twice
        self.assertFalse(self.intel.settle(a, "cut_off"))
        self.assertEqual([j["position"] for j in self.intel.list()], [2, 1])
        seen = []
        self.intel.tick(lambda: "pocket", lambda j, w: seen.append(j) or "x")
        self.assertEqual((ogq.request_of(seen[0]), ogq.follow_of(seen[0]), len(seen[0]["photos"])), (a + "-r1", "job-fromsite-r1", 1))
        self.assertFalse(self.intel.settle(a, "cut_off", request=a))  # a late word about the first start
        self.assertFalse(self.intel.settle(a, "done", request=a))
        got = next(j for j in self.intel.list() if j["id"] == a)
        self.assertEqual((got["state"], got["attempt"], got["machine"]), ("sent", 1, "pocket"))
        self.assertEqual(self.state(self.intel, b), "waiting")

    def test_a_late_done_saves_the_second_start(self):
        jid = self.intel.add(print_job())[1]["id"]
        self.send(self.intel)
        self.intel.settle(jid, "cut_off")
        self.assertTrue(self.intel.settle(jid, "done", request=jid))
        self.assertEqual((self.state(self.intel, jid), self.send(self.intel)), ("done", "empty"))

    def test_three_cut_offs_then_failed_and_a_retry_is_a_new_start(self):
        jid = self.intel.add(print_job())[1]["id"]
        for _ in range(3):
            self.send(self.intel)
            self.intel.settle(jid, "cut_off")
            self.assertEqual(self.state(self.intel, jid), "waiting")
        self.send(self.intel)
        self.intel.settle(jid, "cut_off")
        self.assertEqual(self.state(self.intel, jid), "failed")
        self.assertEqual(self.intel.retry(jid)[1]["attempt"], 4)

    def test_a_failure_and_a_hand_over_failure_retry_differently(self):
        a = self.intel.add(video_job())[1]["id"]
        self.send(self.intel)
        self.intel.settle(a, "failed", "The clips didn't join")
        self.assertEqual(self.intel.list()[0]["error"], "The clips didn't join")
        self.assertEqual(self.intel.retry(a)[1]["attempt"], 1)  # it ran: the film desk needs a new id
        self.assertEqual(ogq.film_body(self.intel._load(a))["id"], f"q-{a}-r1")
        self.intel.cancel(a)
        b = self.intel.add(video_job())[1]["id"]
        with mock.patch.object(ogq, "TRIES_MAX", 1):
            self.intel.tick(lambda: "pocket", mock.Mock(side_effect=TimeoutError))
        self.assertEqual(self.intel.retry(b)[1]["attempt"], 0)  # its answer may have been lost: the same film

    def test_a_machine_that_left_costs_no_try(self):
        jid = self.intel.add(print_job())[1]["id"]
        gpu = iter(["pocket", None] * 5)
        for _ in range(5):
            self.assertEqual(self.intel.tick(lambda: next(gpu), mock.Mock(side_effect=OSError("gone"))), "not_now")
        self.assertEqual(self.intel.tick(lambda: "pocket", mock.Mock(side_effect=ogq.NotNow("game mode"))), "not_now")
        self.assertEqual(self.intel._load(jid)["tries"], 0)

    def test_cancelled_while_it_was_being_sent(self):
        jid = self.intel.add(print_job())[1]["id"]
        swap(self.intel, self.pocket)

        def send(job, where):
            self.assertEqual(self.intel.news("pocket"), [])  # never told half-way
            self.pocket.cancel(jid)
            swap(self.intel, self.pocket)
            return "x"
        self.assertEqual(self.intel.tick(lambda: "pocket", send), "sent")
        self.assertIn("stop it from Jobs", self.intel.list()[0]["note"])
        self.intel.settle(jid, "cut_off")
        self.assertEqual(self.state(self.intel, jid), "cancelled")  # so it doesn't start again

    def test_an_end_that_is_already_known_is_not_sent_again(self):
        jid = self.intel.add(print_job())[1]["id"]
        self.assertEqual(self.intel.tick(lambda: "pocket", lambda j, w: self.fail("sent"), lambda j: ("done", "")), "settled")
        self.assertEqual(self.state(self.intel, jid), "done")

    def test_a_crash_while_sending_leaves_it_waiting_as_the_same_start(self):
        jid = self.intel.add(print_job())[1]["id"]
        with self.assertRaises(KeyboardInterrupt):
            self.intel.tick(lambda: "pocket", mock.Mock(side_effect=KeyboardInterrupt))
        self.assertEqual(self.state(self.intel, jid), "sending")
        q = self.open("intel")
        self.assertEqual((self.state(q, jid), q._load(jid)["attempt"], len(q._load(jid)["photos"])), ("waiting", 0, 1))
        self.assertEqual(self.send(self.intel), "sent")  # and without a restart too


class Storage(Two):
    def test_an_older_kits_files_still_load(self):
        d = os.path.join(tempfile.mkdtemp(), "queue")
        os.makedirs(d)
        ids = {s: f"20261224-12000{i}-abcdef" for i, s in enumerate(("waiting", "sent", "failed", "sending"))}
        for s, jid in ids.items():
            job = {k: v for k, v in print_job().items()} | {"id": jid, "state": s, "created": 1.0, "tries": 0, "note": ""}
            if s == "sent":
                job.update(photos=[], sent_to="pocket", print_id="20261224-120000-abcdef")
            with open(os.path.join(d, jid + ".json"), "w") as f:
                json.dump(job, f)
        q = ogq.JobQueue(os.path.dirname(d), log=quiet)
        got = {j["id"]: j for j in q.list()}
        self.assertEqual({s: got[jid]["state"] for s, jid in ids.items()},
                         {"waiting": "waiting", "sent": "sent", "failed": "failed", "sending": "waiting"})
        self.assertEqual(got[ids["sent"]]["machine"], "pocket")
        self.assertEqual(q.running(), [])  # nobody noted how it was followed: it isn't settled or sent again
        self.assertEqual(len(q._load(ids["waiting"])["photos"]), 1)
        self.assertLess(os.path.getsize(os.path.join(d, ids["waiting"] + ".json")), 1500)
        self.assertEqual(q.retry(ids["failed"])[0], 200)

    def test_the_disk_limit_takes_failed_photos_and_never_waiting_ones(self):
        a = self.intel.add(print_job())[1]["id"]
        with mock.patch.object(ogq, "TRIES_MAX", 1):
            self.intel.tick(lambda: "pocket", mock.Mock(side_effect=RuntimeError))
        b = self.intel.add(print_job())[1]["id"]
        with mock.patch.object(ogq, "DISK_MAX", 250):
            self.assertEqual(self.intel.add(print_job())[0], 200)
            self.assertFalse(self.intel._has({"id": a}))
            self.assertTrue(self.intel._has({"id": b}))
            self.assertEqual(self.intel.add(print_job())[0], 507)
        self.assertEqual(self.intel.retry(a)[0], 409)
        with mock.patch.object(ogq, "JOB_MAX", 10):
            self.assertEqual(self.intel.add(print_job())[0], 413)

    def test_finished_and_cancelled_jobs_drop_their_photos(self):
        a, b = (self.intel.add(print_job())[1]["id"] for _ in "ab")
        swap(self.intel, self.pocket)
        self.send(self.intel)
        self.intel.settle(a, "done")
        self.intel.cancel(b)
        swap(self.intel, self.pocket)
        for q in (self.intel, self.pocket):
            self.assertEqual([n for n in os.listdir(q.dir) if n.endswith((".photos", ".tmp"))], [])


class Pictures(Two):
    def test_only_a_plain_graph_is_taken(self):
        ok, err = ogq.clean_job(image_job(session="chat-123456"))
        self.assertEqual((err, ok["graph"]), ("", {"3": {"class_type": "KSampler", "inputs": {"seed": 1}}}))
        reads = {"1": {"class_type": "LoadImage", "inputs": {"image": "og-image-abc123-1.png"}}}
        self.assertTrue(ogq.clean_job(image_job(graph=reads, photos=[{"name": "og-image-abc123-1.png", "png": PNG}]))[0])
        for bad in ({}, [], None, {"1": "x"}, {"1": {"class_type": "A"}}, {"1": {"class_type": "", "inputs": {}}}, {"1": {"class_type": "A", "inputs": []}},
                    {"1": {"class_type": "A", "inputs": {"t": "x" * 400_000}}}, reads):
            self.assertIsNone(ogq.clean_job(image_job(graph=bad))[0], str(bad)[:80])
        self.assertIsNone(ogq.clean_job(image_job(photos=[{"name": "../x.png", "png": PNG}]))[0])
        self.assertIsNone(ogq.clean_private(image_job())[0])  # not for jobs from outside

    def test_it_waits_and_starts_without_photos(self):
        jid = self.intel.add(image_job(session="chat-123456"))[1]["id"]
        swap(self.intel, self.pocket)
        seen = []
        self.assertEqual(self.pocket.tick(lambda: "pocket", lambda j, w: seen.append(ogq.start_body(j)) or "x"), "sent")
        self.assertEqual(seen[0][0], "/og/queue/image")
        self.assertEqual((seen[0][1]["id"], seen[0][1]["request"]), ("chat-123456", jid))  # its page waits for this id

    def test_what_each_answer_means(self):
        p, v = ({**ogq.clean_job(b)[0], "id": "20261226-120000-abcdef", "attempt": 2} for b in (print_job(), video_job()))
        self.assertEqual(ogq.start_body(p)[1]["request"], "20261226-120000-abcdef-r2")
        self.assertEqual(ogq.read_answer(p, 200, {"id": "x"}), "x")
        self.assertEqual(ogq.read_answer(v, 409, {}), "q-20261226-120000-abcdef-r2")
        for job, status, said, err in ((p, 503, None, ogq.NotNow), (p, 409, {"error": "10 jobs are waiting already."}, ogq.NotNow),
                                       (p, 409, {"error": "Stopped."}, RuntimeError), (v, 500, "x", RuntimeError)):
            with self.assertRaises(err) as e:
                ogq.read_answer(job, status, said)
            self.assertIs(type(e.exception), err)


class RealDesks(unittest.TestCase):
    """The ids of a new start against the desks that will get them."""
    ID = "20261226-120000-abcdef"

    def test_a_new_film_is_made_after_a_cut_off_and_the_same_one_only_once(self):
        desk = og_media.MediaDesk(tempfile.mkdtemp(), tempfile.mkdtemp(), quiet)
        started = []
        desk.installed, desk._go = lambda: True, lambda f: started.append(f["id"])
        job = {**ogq.clean_job(video_job())[0], "id": self.ID, "attempt": 0}
        for attempt, code in ((0, 200), (0, 409), (1, 200), (1, 409)):
            self.assertEqual(desk.start_film(ogq.film_body({**job, "attempt": attempt}))[0], code)
        self.assertEqual(started, [f"q-{self.ID}", f"q-{self.ID}-r1"])

    def test_a_print_is_made_once_per_start(self):
        """Needs og_print.REQUEST_ID to take "-r1" (og_print.py is the joining part's): patched here to that."""
        desk = og_print.PrintDesk(tempfile.mkdtemp(), tempfile.mkdtemp(), quiet)
        started = []
        desk.python, desk._make = __file__, lambda jid, *a: started.append(jid)
        job = {**ogq.clean_job(print_job())[0], "id": self.ID}
        with mock.patch.object(og_print, "REQUEST_ID", re.compile(r"\d{8}-\d{6}-[0-9a-f]{6}(-r\d{1,3})?")):
            for attempt in (0, 0, 1, 1):
                self.assertEqual(desk.start(ogq.start_body({**job, "attempt": attempt})[1])[0], 200)
        self.assertEqual(len(set(desk.requests.values())), 2)


class Outcome(unittest.TestCase):
    """Telling a card or machine that went away from a real render error."""

    def setUp(self):
        self.now, self.docked, self.desk_jobs, self.hist, self.queue = [1_000_000.0], [True], {}, {}, []
        self.dir, self.posted = tempfile.mkdtemp(), []
        self.book = self.open()

    def open(self):
        def comfy(path, body=None):
            if path == "/prompt":
                self.posted.append(body["prompt_id"])
                return {"prompt_id": body["prompt_id"]}
            if path == "/queue":
                return {"queue_running": [[0, p] for p in self.queue]}
            pid = path.split("/")[-1]
            return {pid: self.hist[pid]} if pid in self.hist else {}
        desk = type("Desk", (), {"job": lambda _s, jid: self.desk_jobs.get(jid)})()
        return ogj.JobBook(self.dir, lambda: "pocket", comfy, desk=lambda: desk, clock=lambda: self.now[0], log=quiet, card=lambda: self.docked[0])

    def later(self, s):
        self.now[0] += s
        self.book.tick()

    def printing(self):
        self.book.received("job-print1", "3D print", {})
        self.book.checking("job-print1", "20261226-120000-abcdef", "print")
        self.desk_jobs["20261226-120000-abcdef"] = {"state": "running", "step": "Building"}
        self.book.tick()

    def blocked(self, why):
        self.desk_jobs["20261226-120000-abcdef"] = {"state": "done", "report": {"ok": False, "reasons": [why]}}

    def test_a_print_the_card_left_is_cut_off_and_a_bad_one_failed(self):
        self.printing()
        self.assertEqual(self.book.outcome("job-print1"), ("", ""))
        self.docked[0] = False
        self.later(300)
        self.assertEqual(self.book.outcome("job-print1"), ("", ""))  # its own desk hasn't said it's over
        self.blocked(og_print.GONE)
        self.later(1)
        self.assertEqual(self.book.outcome("job-print1"), ("cut_off", og_print.GONE))
        other = ogj.JobBook(tempfile.mkdtemp(), lambda: "intel", lambda *_: {}, clock=lambda: self.now[0], log=quiet)
        other.copy(json.loads(json.dumps(self.book.news("intel"))))
        self.assertEqual(other.outcome("job-print1")[0], "cut_off")  # the Intel sees the same

    def test_a_real_error_is_failed_even_when_the_card_left(self):
        for away in (False, True):
            for why in ("walls too thin", "The card ran out of memory. Close other GPU apps", "CUDA out of memory. Tried to allocate"):
                self.assertEqual(ogj.outcome({"kind": "print", "state": "failed", "error": why, "away": away, "updated": 0}), ("failed", why))

    def test_an_engine_crash_with_the_card_there_is_failed_once_that_is_sure(self):
        self.printing()
        self.blocked(og_print.GONE)
        self.later(300)
        self.assertEqual(self.book.outcome("job-print1"), ("", ""))  # the card may turn out to be gone
        self.later(61)
        self.assertEqual(self.book.outcome("job-print1")[0], "failed")

    def test_the_card_seen_missing_just_after_the_error(self):
        self.printing()
        self.blocked("CUDA error: unknown error")
        self.later(300)
        self.docked[0] = False
        self.later(20)
        self.assertEqual(self.book.outcome("job-print1")[0], "cut_off")

    def test_a_restart_in_the_middle_is_a_cut_off_for_a_print_but_a_film_carries_on(self):
        self.printing()
        self.book.update({"id": "q-film-1", "kind": "video", "title": "Car"})
        self.book.save()
        self.desk_jobs.clear()
        self.book = self.open()
        self.later(300)
        self.assertEqual(self.book.outcome("job-print1")[0], "cut_off")
        self.assertEqual(self.book.jobs["q-film-1"]["state"], "interrupted")
        self.assertEqual(self.book.outcome("q-film-1"), ("", ""))
        self.book.update({"id": "q-film-1", "state": "failed", "error": "The first clip failed, so the rest weren't tried: the image engine kept stopping"})
        self.assertEqual(self.book.outcome("q-film-1")[0], "cut_off")

    def test_done_stopped_removed_and_never_heard_of(self):
        self.printing()
        self.desk_jobs["20261226-120000-abcdef"] = {"state": "done", "report": {"ok": True}}
        self.later(1)
        self.assertEqual(self.book.outcome("job-print1"), ("done", ""))
        self.book.queued({"id": "job-img001", "kind": "image", "title": "fox"}, "p1")
        self.book.stop("job-img001")
        self.assertEqual(self.book.outcome("job-img001"), ("failed", "Stopped."))
        self.book.remove(["job-img001"])
        self.assertEqual(self.book.outcome("job-img001")[0], "failed")
        self.assertEqual(self.book.outcome("job-nobody", self.now[0] - 3600), ("", ""))
        self.assertEqual(self.book.outcome("job-nobody", self.now[0] - 90_000)[0], "failed")

    def test_a_queued_picture_starts_once_and_ends(self):
        b = {"id": "q-20261226-120000-abcdef", "title": "A fox", "graph": {"1": {"class_type": "A", "inputs": {}}}}
        self.assertEqual(self.book.start_image(b)[0], 200)
        self.assertTrue(self.book.start_image(b)[1]["repeat"])
        self.book.jobs.clear()  # it stopped before it could note it: found again in ComfyUI
        self.queue[:] = self.posted
        self.assertEqual(self.book.start_image(b)[0], 200)
        self.assertEqual(len(self.posted), 1)
        self.queue.clear()
        self.hist[self.posted[0]] = {"status": {"status_str": "success"}, "outputs": {"9": {"images": [{"filename": "a.png", "type": "output"}]}}}
        self.later(5)
        self.assertEqual(self.book.outcome(b["id"]), ("done", ""))

    def test_a_picture_comfyui_forgot_is_cut_off_and_one_it_refused_is_not_started(self):
        b = {"id": "q-20261226-120000-abcdef-r1", "title": "A fox", "graph": {"1": {"class_type": "A", "inputs": {}}}}

        def no(_):
            raise urllib.error.HTTPError("u", 400, "Bad", {}, io.BytesIO(b'{"error": {"message": "Value not in list"}}'))
        self.assertEqual(self.book.start_image(b, no), (400, {"error": "ComfyUI refused it: Value not in list"}))
        self.assertEqual(self.book.start_image(b, mock.Mock(side_effect=ConnectionRefusedError))[0], 503)
        self.assertEqual(self.book.start_image({**b, "graph": None})[0], 400)
        self.assertEqual(self.book.jobs, {})
        self.assertEqual(self.book.start_image(b, mock.Mock(side_effect=TimeoutError))[0], 200)  # it may have it: watch it
        self.later(5)
        self.later(100)
        self.assertEqual(self.book.outcome(b["id"])[0], "cut_off")


class Anything(Two):
    """Random docking, lost answers, restarts, PCs that can't hear each other and cancels: no start is made twice, a job's next
    start never begins while the one before it is still going, and every job that wasn't cancelled gets made. OG_SEEDS=60 for more."""

    def test_whatever_happens(self):
        for seed in range(int(os.environ.get("OG_SEEDS", 1))):
            with self.subTest(seed=seed):
                self.setUp()
                self.go(random.Random(seed))

    def go(self, rnd):
        qs, jobs, cancelled = {"intel": self.intel, "pocket": self.pocket}, [], set()
        asks = rnd.random() < .5  # whether the job history is looked at before a start
        desk, made = {}, {}   # request -> running | done | cut_off (kept on the Pocket's disk) ; job -> times finished

        def send(job, _where):
            r = ogq.request_of(job)
            if r not in desk:
                self.assertTrue(job["photos"])
                self.assertFalse([k for k, v in desk.items() if k.startswith(job["id"]) and v == "running"], "two starts at once")
                self.assertFalse(made.get(job["id"]), "made twice")
                desk[r] = "running"
            if rnd.random() < lost:
                raise TimeoutError("the answer was lost")
            return r

        def settle(q):
            for j in q.running():
                if desk.get(j["request"]) in ("done", "cut_off"):
                    q.settle(j["id"], desk[j["request"]], request=j["request"])

        with mock.patch.object(ogq, "TRIES_MAX", 999), mock.patch.object(ogq, "CUTS_MAX", 999), mock.patch.object(ogq, "ASK_AGAIN_S", -1):
            for step in range(150):
                calm = step > 100
                docked, home, lost = calm or rnd.random() < .6, calm or rnd.random() < .7, 0 if calm else .3
                if step < 90 and rnd.random() < .1 and len(jobs) < 6:
                    jobs.append(rnd.choice(list(qs.values())).add(print_job())[1]["id"])
                if home:
                    swap(qs["intel"], qs["pocket"])
                if jobs and not calm and rnd.random() < .03:
                    jid = rnd.choice(jobs)
                    if rnd.choice(list(qs.values())).cancel(jid)[0] == 200:
                        cancelled.add(jid)
                for r, v in list(desk.items()):
                    if v == "running" and not docked:
                        desk[r] = "cut_off"
                    elif v == "running" and rnd.random() < .5:
                        desk[r] = "done"
                        made[r[:22]] = made.get(r[:22], 0) + 1
                both = rnd.random() < .2 and not calm  # both think they lead for a moment
                for me, q in qs.items():
                    if both or not home or me == ("pocket" if docked else "intel"):
                        settle(q)
                        q.tick(lambda me=me: "pocket" if docked and (home or me == "pocket") else None, send,
                               asks and (lambda j: (desk.get(ogq.request_of(j), "").replace("running", ""), "")))
                if rnd.random() < .05:
                    me = rnd.choice(list(qs))
                    qs[me] = self.open(me)
        for jid in jobs:
            self.assertLessEqual(made.get(jid, 0), 1)
            states = {self.state(q, jid) for q in qs.values()}
            self.assertEqual(len(states), 1)
            if jid not in cancelled:
                self.assertEqual((made.get(jid), states), (1, {"done"}))


if __name__ == "__main__":
    unittest.main()
