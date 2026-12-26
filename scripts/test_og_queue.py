"""Self-test for og_queue.py (kit 1.9.31 job inbox):  python -m unittest scripts/test_og_queue.py"""
import base64, importlib.util, os, tempfile, unittest

spec = importlib.util.spec_from_file_location("ogq", os.path.join(os.path.dirname(__file__), "og_queue.py"))
ogq = importlib.util.module_from_spec(spec); spec.loader.exec_module(ogq)

PNG = base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"0" * 32).decode()


def job(**over):
    b = {"kind": "print", "title": "3D print, 100 mm", "session": None,
         "photos": [{"name": "og-print-abc123-front.png", "png": PNG}],
         "make": {"photos": [{"id": "front", "file": "og-print-abc123-front.png", "cut": "x", "label": "Front"}],
                  "cutout": {}, "shapes": [], "height_mm": 100, "printer": "fdm"}}
    b.update(over)
    return b


class QueueTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.q = ogq.JobQueue(self.dir, log=lambda *_: None)

    def test_only_clean_print_jobs_are_taken(self):
        self.assertEqual(self.q.add(job())[0], 200)
        self.assertEqual(self.q.add(job(kind="image"))[0], 400)
        self.assertEqual(self.q.add(job(photos=[{"name": "../evil.png", "png": PNG}]))[0], 400)
        gif = base64.b64encode(b"GIF89a").decode()
        self.assertEqual(self.q.add(job(photos=[{"name": "og-print-abc123-front.png", "png": gif}]))[0], 400)
        bad = job()
        bad["make"]["photos"][0]["file"] = "og-print-abc123-side.png"
        self.assertEqual(self.q.add(bad)[0], 400)
        self.assertEqual(self.q.add("nope")[0], 400)

    def test_waits_without_the_gpu_then_hands_over_oldest_first(self):
        a = self.q.add(job(title="first"))[1]
        b = self.q.add(job(title="second"))[1]
        self.assertEqual((a["position"], b["position"]), (1, 2))
        self.assertEqual(self.q.tick(lambda: None, lambda j, w: self.fail("sent without a GPU")), "no_gpu")
        sent = []
        self.assertEqual(self.q.tick(lambda: "pocket", lambda j, w: sent.append(j["title"]) or "20261224-120000-abcdef"), "sent")
        self.assertEqual(sent, ["first"])
        listed = {j["title"]: j for j in self.q.list()}
        self.assertEqual(listed["first"]["state"], "sent")
        self.assertEqual(listed["first"]["print_id"], "20261224-120000-abcdef")
        self.assertEqual(listed["second"]["position"], 1)
        self.assertNotIn("photos", listed["first"])  # the studio never gets the photos back
        self.assertEqual(len(self.q._load(a["id"])["photos"]), 1)  # kept until it's finished (docs/INTERFACE_CONTRACT.md)
        self.assertTrue(self.q.settle(a["id"], "done"))
        self.assertEqual(self.q._load(a["id"])["photos"], [])

    def test_retries_then_gives_up(self):
        self.q.add(job())

        def boom(j, w):
            raise RuntimeError("Pocket said no")
        self.assertEqual(self.q.tick(lambda: "pocket", boom), "retry")
        self.assertEqual(self.q.tick(lambda: "pocket", boom), "retry")
        self.assertEqual(self.q.tick(lambda: "pocket", boom), "failed")
        self.assertEqual(self.q.list()[0]["state"], "failed")
        self.assertIn("Pocket said no", self.q.list()[0]["error"])
        self.assertEqual(self.q.tick(lambda: "pocket", boom), "empty")

    def test_cancel_and_restart(self):
        a = self.q.add(job())[1]
        b = self.q.add(job())[1]
        self.assertEqual(self.q.cancel(a["id"])[0], 200)
        self.assertEqual(self.q.cancel(a["id"])[0], 409)
        self.assertEqual(self.q.cancel("../../x")[0], 404)
        s = self.q._load(b["id"])
        s["state"] = "sending"
        self.q._save(s)
        again = ogq.JobQueue(self.dir, log=lambda *_: None)  # a hand-over cut off by a restart waits again
        self.assertEqual(again._load(b["id"])["state"], "waiting")

    def test_queue_is_capped(self):
        for _ in range(ogq.QUEUE_MAX):
            self.assertEqual(self.q.add(job())[0], 200)
        self.assertEqual(self.q.add(job())[0], 429)

    def test_upload_form(self):
        body, ctype = ogq.multipart("og-print-abc123-front.png", b"PNGDATA", boundary="B")
        self.assertEqual(ctype, "multipart/form-data; boundary=B")
        self.assertIn(b'name="image"; filename="og-print-abc123-front.png"', body)
        self.assertIn(b"PNGDATA", body)
        self.assertIn(b'name="overwrite"\r\n\r\ntrue', body)
        self.assertTrue(body.endswith(b"--B--\r\n"))


def video(**over):
    clip = {"11": {"class_type": "LoadImage", "inputs": {"image": "og-video-abc123-1.png"}},
            "90": {"class_type": "CreateVideo", "inputs": {}}}
    b = {"kind": "video", "title": "Car on a shelf", "source": "gh-7",
         "photos": [{"name": "og-video-abc123-1.png", "png": PNG}],
         "film": {"cut": 5, "pace": "wan22-1280x720-5", "scenes": [{"id": 1, "clip": clip}]}}
    b.update(over)
    return b


class VideoTests(unittest.TestCase):
    def setUp(self):
        self.q = ogq.JobQueue(tempfile.mkdtemp(), log=lambda *_: None)

    def test_clean_video_jobs_are_taken(self):
        code, out = self.q.add(video())
        self.assertEqual((code, out["kind"], out["source"]), (200, "video", "gh-7"))
        self.assertTrue(self.q.has_source("gh-7"))
        self.assertFalse(self.q.has_source("gh-8"))

    def test_bad_video_jobs_are_refused(self):
        other = {"11": {"class_type": "LoadImage", "inputs": {"image": "og-video-zzz999-1.png"}}}
        for bad in (video(photos=[{"name": "og-print-abc123-front.png", "png": PNG}]),
                    video(film={"cut": 5, "scenes": [{"clip": other}]}),
                    video(film={"cut": 5, "scenes": [{"clip": {"1": {"class_type": "KSampler", "inputs": {}}}}]}),
                    video(film={"cut": 99, "scenes": video()["film"]["scenes"]}),
                    video(film={"cut": 5, "scenes": [{**video()["film"]["scenes"][0], "follow": True}]})):
            self.assertEqual(self.q.add(bad)[0], 400, bad)
        job, _ = ogq.clean_job(video(source="evil"))
        self.assertIsNone(job["source"])

    def test_film_body_is_the_same_film_every_time(self):
        job, _ = ogq.clean_job(video())
        job["id"] = "20261225-120000-abcdef"
        f = ogq.film_body(job)
        self.assertEqual(f["id"], "q-20261225-120000-abcdef")
        self.assertEqual((f["cut"], len(f["scenes"]), f["song"]), (5.0, 1, None))
        self.assertNotIn("photos", f)

    def test_only_the_owners_open_labelled_issues(self):
        issue = {"number": 7, "state": "open", "user": {"login": "ogstreamz196"}, "labels": [{"name": "forge-video"}],
                 "body": "Car challenge\nJob: `inbox/car-challenge/job.json`"}
        self.assertEqual(ogq.video_from_issue(issue, "ogstreamz196"), "inbox/car-challenge/job.json")
        self.assertIsNone(ogq.video_from_issue({**issue, "user": {"login": "someone"}}, "ogstreamz196"))
        self.assertIsNone(ogq.video_from_issue({**issue, "state": "closed"}, "ogstreamz196"))
        self.assertIsNone(ogq.video_from_issue({**issue, "labels": []}, "ogstreamz196"))
        self.assertIsNone(ogq.video_from_issue({**issue, "pull_request": {}}, "ogstreamz196"))
        self.assertIsNone(ogq.video_from_issue({**issue, "body": "Job: inbox/../../etc/job.json"}, "ogstreamz196"))

    def test_ref_is_forge_inbox_or_a_claude_branch(self):
        self.assertEqual(ogq.video_ref({"body": "Job: inbox/a-b/job.json"}), "forge-inbox")
        self.assertEqual(ogq.video_ref({"body": "Ref: `claude/forge-car`"}), "claude/forge-car")
        self.assertEqual(ogq.video_ref({"body": "Ref: main"}), "forge-inbox")
        self.assertEqual(ogq.video_ref({"body": "Ref: claude/../main"}), "forge-inbox")

    def test_job_json_becomes_a_queue_body(self):
        raw = base64.b64decode(PNG)
        bundle = {"title": "Car", "pictures": ["og-video-abc123-1.png"], "film": video()["film"]}
        asked = []
        body, err = ogq.video_job(bundle, "inbox/car", lambda p: asked.append(p) or raw, 7)
        self.assertEqual((err, body["source"], asked), ("", "gh-7", ["inbox/car/og-video-abc123-1.png"]))
        self.assertEqual(ogq.video_job({**bundle, "pictures": ["../x.png"]}, "inbox/car", lambda p: raw, 7)[0], None)
        def gone(_):
            raise OSError("404")
        self.assertIn("couldn't be read", ogq.video_job(bundle, "inbox/car", gone, 7)[1])


if __name__ == "__main__":
    unittest.main()
