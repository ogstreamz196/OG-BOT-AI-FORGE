"""Songs and videos (kit 1.9.41): model downloads and whole films, with a stand-in ComfyUI."""
import io
import json
import os
import sys
import tempfile
import time
import unittest
import urllib.error

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import og_media as m  # noqa: E402
import testkit  # noqa: E402


class Comfy:
    """Finishes every graph straight away; a graph with {"fail": ...} fails, {"refuse": ...} is refused."""
    def __init__(self, root):
        self.out, self.graphs, self.hist = os.path.join(root, "ComfyUI_windows_portable", "ComfyUI", "output"), [], {}
        self.down = 0

    def __call__(self, path, body=None):
        if path == "/prompt":
            if self.down:
                self.down -= 1
                raise OSError("off")
            g = body["prompt"]
            if "refuse" in g:
                raise urllib.error.HTTPError("u", 400, "bad", {}, io.BytesIO(json.dumps(
                    {"node_errors": {"1": {"class_type": "UNETLoader", "errors": [{"message": "Value not in list", "details": "wan"}]}}}).encode()))
            self.graphs.append(g)
            pid = f"p{len(self.graphs)}"
            if "fail" in g:
                self.hist[pid] = {"status": {"completed": False, "status_str": "error",
                                             "messages": [["execution_error", {"exception_message": g["fail"]}]]}, "outputs": {}}
            else:
                name = f"{pid}.{'png' if g.get('kind') == 'pic' else 'mp4'}"
                os.makedirs(os.path.join(self.out, "og"), exist_ok=True)
                open(os.path.join(self.out, "og", name), "w").close()
                self.hist[pid] = {"status": {"completed": True}, "outputs": {"9": {"images": [
                    {"filename": name, "subfolder": "og", "type": "output"}], "animated": [True]}}}
            return {"prompt_id": pid}
        if path.startswith("/history/"):
            return self.hist and {path[9:]: self.hist[path[9:]]}
        return {"queue_running": [], "queue_pending": []}


class Films(unittest.TestCase):
    def setUp(self):
        self.root, self.here = tempfile.mkdtemp(), tempfile.mkdtemp()
        os.makedirs(os.path.join(self.root, "ComfyUI_windows_portable", "python_embeded"))
        os.makedirs(os.path.join(self.root, "ComfyUI_windows_portable", "ComfyUI", "output"))
        os.makedirs(os.path.join(self.root, "ComfyUI_windows_portable", "ComfyUI", "input"))
        self.comfy, self.told, self.made, self.ran = Comfy(self.root), [], [], []
        self.stop = False
        self.desk = self.new()
        open(self.desk.python, "w").close()

    def new(self):
        def tell(j):
            self.told.append(j)
            return {"state": "stopped" if self.stop else "running"}
        d = m.MediaDesk(self.here, self.root, lambda *_: None, comfy=self.comfy, tell=tell,
                        made=lambda sid, f: self.made.append((sid, f)))
        d.poll_s = 0.001

        def python(args, timeout):
            self.ran.append(args)
            if args[0] == "--join":
                with open(args[1], encoding="utf-8") as f:
                    self.spec = json.load(f)
                open(self.spec["out"], "w").close()
            else:
                open(args[2], "w").close()
            return type("R", (), {"returncode": 0, "stderr": "", "stdout": ""})()
        d._python = python
        return d

    def wait(self, fid="film-0001"):
        for _ in range(2000):
            f = self.desk.film(fid)
            # Wait for the worker to finish too: the film says "done" a moment before it hands the file on (`made`).
            if f and f["state"] != "running" and fid not in self.desk.working:
                return self.desk.film(fid)
            time.sleep(0.002)
        self.fail("the film never ended")

    def scenes(self, n, **more):
        return [{"id": i, "picture": {"kind": "pic", "n": i}, "clip": {"load": {"image": "{{picture}}"}, "n": i}, **more} for i in range(1, n + 1)]

    def test_a_film_makes_every_picture_then_every_clip_then_joins_them(self):
        code, _ = self.desk.start_film({"id": "film-0001", "cut": 5, "pace": "wan", "scenes": self.scenes(3)})
        self.assertEqual(code, 200)
        f = self.wait()
        self.assertEqual(f["state"], "done", f["error"])
        self.assertEqual([g.get("kind") for g in self.comfy.graphs], ["pic", "pic", "pic", None, None, None])
        self.assertEqual(self.comfy.graphs[3]["load"]["image"], "og/p1.png [output]")
        self.assertEqual([os.path.basename(c) for c in self.spec["clips"]], ["p4.mp4", "p5.mp4", "p6.mp4"])
        self.assertEqual(self.made[0][1]["filename"], f["file"]["filename"])
        self.assertEqual(self.told[-1]["state"], "done")
        self.assertIn("wan", m.MediaDesk(self.here, self.root).pace)  # how fast this card is, kept for the next estimate
        self.assertEqual(self.desk.finished(f["file"])[1], "video/mp4")
        for bad in ({"filename": "../../../x.mp4"}, {"filename": "nope.mp4"}, {"filename": "og/p1.txt"}, {}):
            self.assertIsNone(self.desk.finished(bad))

    def test_a_continuous_shot_starts_each_part_from_the_last_picture(self):
        s = [{"clip": {"load": "{{picture}}"}, "picture": {"kind": "pic"}}] + [{"clip": {"load": "{{picture}}"}, "follow": True}] * 2
        self.desk.start_film({"id": "film-0001", "cut": 5, "scenes": s})
        self.assertEqual(self.wait()["state"], "done")
        self.assertEqual([a[0] for a in self.ran], ["--last", "--last", "--join"])
        self.assertEqual(self.comfy.graphs[2]["load"], "og-film-film-0001-2.png [input]")

    def test_one_bad_clip_doesnt_lose_the_film_but_a_bad_first_one_stops_it(self):
        s = self.scenes(3)
        s[1]["clip"] = {"fail": "CUDA out of memory"}
        self.desk.start_film({"id": "film-0001", "cut": 5, "scenes": s})
        f = self.wait()
        self.assertEqual((f["state"], len(self.spec["clips"])), ("done", 2))
        self.assertIn("1 of 3", f["notes"][0])
        s = self.scenes(3)
        s[0]["clip"] = {"refuse": 1}
        self.desk.start_film({"id": "film-0002", "cut": 5, "scenes": s})
        f = self.wait("film-0002")
        self.assertEqual(f["state"], "failed")
        self.assertIn("Value not in list", f["error"])

    def test_it_waits_for_the_card_and_stops_when_told(self):
        self.comfy.down = 2
        self.desk.start_film({"id": "film-0001", "cut": 5, "scenes": self.scenes(1)})
        self.assertEqual(self.wait()["state"], "done")
        self.assertTrue(any("Waiting for the RTX 5080" in t.get("step", "") for t in self.told))
        self.stop = True
        self.desk.start_film({"id": "film-0002", "cut": 5, "scenes": self.scenes(1)})
        self.assertEqual(self.wait("film-0002")["state"], "stopped")

    def test_a_film_carries_on_after_a_restart_without_doing_work_twice(self):
        s = self.scenes(2)
        self.desk._save({"id": "film-0001", "title": "T", "chat": "", "cut": 5.0, "song": None, "state": "running", "step": "", "error": "",
                         "file": None, "notes": [], "created": 0, "scenes": [
                             {**s[0], "picture_file": {"filename": "a.png", "subfolder": "", "type": "output"},
                              "clip_file": {"filename": "a.mp4", "subfolder": "", "type": "output"}},
                             {**s[1], "picture_file": {"filename": "b.png", "subfolder": "", "type": "output"}}]})
        open(os.path.join(self.comfy.out, "a.mp4"), "w").close()
        self.desk = self.new()
        for f in self.desk.unfinished():
            self.desk._go(f)
        self.assertEqual(self.wait()["state"], "done")
        self.assertEqual(len(self.comfy.graphs), 1)

    def test_bad_requests_are_refused(self):
        ok = {"id": "film-0001", "cut": 5, "scenes": self.scenes(1)}
        self.assertEqual(m.check_film(ok), "")
        for bad in ({"id": "../x"}, {"scenes": []}, {"scenes": [{"picture": {}}]}, {"cut": 0}, {"cut": "x"}, {"song": "a.mp3"}):
            self.assertTrue(m.check_film({**ok, **bad}), bad)
        self.assertEqual(self.desk.start_film({**ok, "song": {"filename": "../../../secret", "subfolder": "", "type": "output"}})[0], 400)
        self.assertIsNone(self.desk.film("../../etc"))


class Models(unittest.TestCase):
    def setUp(self):
        self.root, self.here, self.got = tempfile.mkdtemp(), tempfile.mkdtemp(), []
        self.why = "go"

        def download(url, path, size, sha, tick):
            tick(1)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            with open(path, "wb") as f:
                testkit.grow(f, size)
            self.got.append(os.path.basename(path))
        self.desk = m.MediaDesk(self.here, self.root, lambda *_: None, download=download, gate=lambda: self.why)
        os.makedirs(os.path.dirname(self.desk.python))
        open(self.desk.python, "w").close()
        m.shutil.disk_usage, self.real = (lambda p: type("D", (), {"free": 500e9})()), m.shutil.disk_usage

    def tearDown(self):
        m.shutil.disk_usage = self.real

    def test_songs_come_first_then_video_and_sound_only_when_asked(self):
        self.why = "waiting for the render to finish"
        self.assertEqual(self.desk.fetch_next(), "wait")
        self.assertEqual(self.got, [])
        self.why = "go"
        while self.desk.fetch_next() == "ok":
            pass
        self.assertIn("ace_music", self.got[0])
        self.assertEqual(len(self.got), 7)
        st = self.desk.status()["packs"]
        self.assertTrue(st["song"]["ready"] and st["video"]["ready"] and not st["sound"]["ready"] and not st["sound"]["wanted"])
        self.desk.get("sound")
        self.assertEqual(self.desk.fetch_next(), "ok")
        self.assertIn("sound", m.MediaDesk(self.here, self.root).want)  # remembered after a restart

    def test_it_never_fills_the_drive(self):
        m.shutil.disk_usage = lambda p: type("D", (), {"free": 62e9})()
        self.assertEqual(self.desk.fetch_next(), "wait")
        self.assertIn("not enough space", self.desk.status()["note"])

    def test_the_gate(self):
        self.assertEqual(m.media_ready(True, False, True, False), "go")
        for a in ((False, False, True, False), (True, True, True, False), (True, False, False, False), (True, False, True, True)):
            self.assertIn("waiting", m.media_ready(*a))

    def test_every_download_is_pinned(self):
        for f in sum(m.PACKS.values(), []):
            self.assertRegex(f[2], r"/resolve/[0-9a-f]{40}/")
            self.assertRegex(f[4], r"^[0-9a-f]{64}$")
            self.assertGreater(f[3], 10**8)

    def test_time_left(self):
        self.assertEqual(m.clips_left_note([], 5), "")
        self.assertEqual(m.clips_left_note([300, 60, 60], 10), " · about 10 min left")
        self.assertEqual(m.clips_left_note([600], 9), " · about 1 h 30 min left")


class SharedLine(unittest.TestCase):
    def test_a_film_waits_for_a_print_and_can_be_stopped_there(self):
        """Kit 1.9.58: prints and films share one line for the RTX 5080."""
        import og_print
        line, said = og_print.CardLine(0.01), []
        with tempfile.TemporaryDirectory() as d:
            desk = m.MediaDesk(d, d, lambda *_: None, line=line,
                               tell=lambda j: said.append(j["step"]) or {"state": "stopped" if len(said) > 2 else "running"})
            film = {"id": "f", "title": "Film"}
            with line.turn(line.join()):
                with self.assertRaises(InterruptedError), desk._turn(film):
                    self.fail("it started beside the print")
            self.assertIn("1 job before it", said[0])
            with desk._turn(film):
                self.assertIsNotNone(line.now)
            self.assertIsNone(line.now)


if __name__ == "__main__":
    unittest.main()
