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
        self.assertEqual(self.q._load(a["id"])["photos"], [])  # dropped once handed over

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


if __name__ == "__main__":
    unittest.main()
