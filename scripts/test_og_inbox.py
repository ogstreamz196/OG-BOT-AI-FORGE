"""Self-test for the private job inbox (kit 1.9.51):  python -m unittest scripts/test_og_inbox.py"""
import base64, importlib.util, os, tempfile, unittest


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, os.path.join(os.path.dirname(__file__), file))
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
    return m


x, q = load("oin", "og_inbox.py"), load("oin_q", "og_queue.py")
PNG = base64.b64encode(b"\x89PNG....").decode()
JID = "20261225-100000-abcdef"
PHOTO = "og-print-abcd-front.png"


def print_job(**more):
    return {"id": JID, "kind": "print", "title": "Car", "body": {"photos": [{"name": PHOTO, "png": PNG}], "make": {"photos": [{"id": "front", "file": PHOTO}], "height_mm": 60}, **more}}


class Desk:
    def __init__(self, report=None, edit=True, answer=(200, {"id": "20261225-100001-abcdef"}), busy=False):
        self.comfy, self.out, self.python, self.report = tempfile.mkdtemp(), tempfile.mkdtemp(), "none", report or {"ok": True, "size_mm": [1, 2, 3]}
        os.makedirs(os.path.join(self.comfy, "input"))
        self.edit, self.answer, self.b, self.asked = edit, answer, busy, []
    def busy(self): return self.b
    def status(self): return {"edit": self.edit}
    def start(self, b, stopped): self.asked.append(b); return self.answer
    def job(self, jid): return {"state": "done", "report": self.report}


class Book:
    def __init__(self, stop=False): self.said, self.stop_it = [], stop
    def update(self, b): self.said.append(b["state"])
    def checking(self, *a): self.said.append("checking")
    def stopped(self, tag): return self.stop_it
    def stop(self, sid): self.said.append("stop")


def run(got, desk=None, gate="go", book=None, films=None, answer=None, off=False):
    said, desk = [], desk or Desk()
    def call(name, args):
        said.append((name, args))
        return got if name == "claim_forge_job" else answer or args["p_state"]
    box = x.Inbox(tempfile.mkdtemp(), lambda: desk, lambda: films, lambda: book, q.clean_private, q.film_body, call, lambda: gate, lambda: None, lambda: off, log=lambda *_: None, nap=lambda s: None)
    took = box.step()
    return took, [a for n, a in said if n == "report_forge_job"], said, desk


class InboxTests(unittest.TestCase):
    def test_makes_a_print_and_reports(self):
        book = Book()
        took, told, _, desk = run(print_job(), book=book)
        self.assertTrue(took)
        self.assertEqual((told[-1]["p_state"], told[-1]["p_result"]["size_mm"]), ("done", [1, 2, 3]))
        self.assertEqual(desk.asked[0]["request"], JID)  # a second go never makes it twice
        self.assertEqual(book.said, ["running", "checking", "done"])
        self.assertTrue(os.path.isfile(os.path.join(desk.comfy, "input", PHOTO)))

    def test_claims_nothing_while_it_cannot_work(self):
        self.assertEqual(run(print_job(), gate="the Forge is off")[2], [])
        self.assertEqual(run(print_job(), desk=Desk(busy=True))[2], [])
        self.assertFalse(run(None)[0])

    def test_drawn_sides_only_where_the_editor_is(self):
        drawn = {"photos": [], "draw": [1]}
        self.assertEqual(run(print_job(drawn=drawn))[3].asked[0]["make"], drawn)
        _, told, _, desk = run(print_job(drawn=drawn), desk=Desk(edit=False))
        self.assertEqual(desk.asked[0]["make"]["height_mm"], 60)
        self.assertIn("photo alone", told[-1]["p_result"]["plan"])

    def test_refuses_odd_jobs(self):
        bad = print_job(); bad["body"]["photos"][0]["name"] = "../../x.png"
        for job in (bad, {"id": JID, "kind": "shell", "body": {"run": "x"}}, {"id": JID, "kind": "print", "body": None}):
            _, told, _, desk = run(job)
            self.assertEqual((told[-1]["p_state"], desk.asked), ("failed", []))

    def test_failed_busy_stopped_and_cancelled(self):
        self.assertEqual(run(print_job(), desk=Desk({"ok": False, "reasons": ["Too thin"]}))[1][-1]["p_note"], "Too thin")
        self.assertEqual(run(print_job(), desk=Desk(answer=(409, {"error": "busy"})))[1][-1]["p_state"], "waiting")
        stopped = {"ok": False, "status": "stopped"}
        self.assertEqual(run(print_job(), desk=Desk(stopped), off=True)[1][-1]["p_state"], "waiting")
        self.assertEqual(run(print_job(), desk=Desk(stopped), book=Book(stop=True))[1][-1]["p_state"], "failed")

    def test_a_video_goes_to_the_film_desk(self):
        class Films:
            def start_film(self, b): self.b = b; return 200, {}
            def film(self, fid): return {"state": "done", "notes": []}
        f, name = Films(), "og-video-abcdef-1.png"
        clip = {"a": {"class_type": "LoadImage", "inputs": {"image": name}}}
        _, told, _, _ = run({"id": JID, "kind": "video", "title": "V", "body": {"photos": [{"name": name, "png": PNG}], "film": {"cut": 5, "scenes": [{"clip": clip}]}}}, films=f)
        self.assertEqual((f.b["id"], told[-1]["p_state"]), ("q-" + JID, "done"))

    def picture_job(self, **more):
        g = lambda name: {"a": {"class_type": "LoadImage", "inputs": {"image": name}}}
        draw = [{"file": "og-print-abcd-one.png", "label": "one", "graph": g(PHOTO)}, {"file": "og-print-abcd-two.png", "label": "two", "graph": g("og-print-abcd-one.png")}]
        return {"id": JID, "kind": "picture", "title": "P", "body": {"photos": [{"name": PHOTO, "png": PNG}], "draw": draw, **more}}

    def test_pictures_come_back(self):
        desk = Desk()
        def draw_only(steps, stopped):
            desk.steps = steps
            return [] if stopped("Drawing one") else [desk.comfy + "/a.png"] * len(steps)
        desk.draw_only = draw_only
        was, x.Inbox.small = x.Inbox.small, lambda self, d, files, limit: [str(limit)] * len(files)
        try:
            _, told, _, _ = run(self.picture_job(), desk)
        finally:
            x.Inbox.small = was
        self.assertEqual((told[-1]["p_state"], told[-1]["p_result"]), ("done", {"pictures": ["135000"] * 2}))
        self.assertEqual([len(s["graphs"]) for s in desk.steps], [1, 1])

    def test_a_picture_job_waits_or_stops(self):
        for err, state in ((BlockingIOError("busy"), "waiting"), (InterruptedError(), "waiting"), (RuntimeError("no models"), "failed")):
            desk = Desk()
            def draw_only(steps, stopped, err=err): raise err
            desk.draw_only = draw_only
            self.assertEqual(run(self.picture_job(), desk)[1][-1]["p_state"], state)

    def test_pictures_only_read_their_own_photos(self):
        bad = {"a": {"class_type": "LoadImage", "inputs": {"image": "someone-else.png"}}}
        for draw in ([], [{"file": "og-print-abcd-one.png", "graph": bad}], [{"file": "../x.png", "graph": bad}], "x"):
            self.assertEqual(run(self.picture_job(draw=draw))[1][-1]["p_state"], "failed")
        self.assertIsNone(q.clean_job({**self.picture_job()["body"], "kind": "picture"})[0])  # the studio's own queue doesn't take them

    def test_small_pictures(self):
        try:
            from PIL import Image
        except ImportError:
            self.skipTest("needs Pillow")
        import sys
        d = tempfile.mkdtemp(); p = os.path.join(d, "a.png")
        Image.effect_noise((900, 900), 90).convert("RGBA").save(p)
        desk = Desk(); desk.python = sys.executable
        box = x.Inbox(os.path.dirname(os.path.abspath(__file__)), None, None, None, None, None, None, None, None, None)
        got = box.small(desk, [p, p], 60000)
        self.assertEqual(len(got), 2)
        self.assertTrue(100 < len(base64.b64decode(got[0])) <= 60000)

    def test_the_gate(self):
        g = load("oin_srv", "og-drive-server.py").private_inbox_gate
        self.assertEqual(g(True, False, True, True, True), "go")
        self.assertEqual(g(True, True, True, True, True), "the Forge is off")
        self.assertNotEqual(g(False, False, True, True, True), "go")


if __name__ == "__main__":
    unittest.main()
