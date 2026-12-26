"""Self-test for og_worker.py (small jobs on the Intel):  python -m unittest scripts/test_og_worker.py"""
import importlib.util, json, os, threading, unittest

spec = importlib.util.spec_from_file_location("ogw", os.path.join(os.path.dirname(__file__), "og_worker.py"))
ogw = importlib.util.module_from_spec(spec); spec.loader.exec_module(ogw)

ALL = ["qwen2.5:1.5b", "qwen2.5-coder:14b", "qwen2.5-coder:3b", "qwen3:4b", "phi4-mini:latest", "llama3.2:3b", "qwen2.5:3b", "gemma3:4b"]
SCHEMA = {"type": "object", "required": ["n"], "properties": {"n": {"type": "integer"}, "tags": {"type": "array", "items": {"type": "string"}}}}


class WorkerTests(unittest.TestCase):
    def setUp(self):
        self.t, self.is_busy, self.installed, self.answers, self.asked, self.logged = 1_800_000_000.0, False, ALL, [], [], []
        self.w = ogw.Worker(self.ask, lambda: self.is_busy, lambda: self.installed, clock=lambda: self.t, log=self.logged.append)

    def ask(self, model, messages, max_tokens, schema):
        self.asked.append((model, messages, max_tokens, schema))
        self.t += 2
        a = self.answers.pop(0) if self.answers else "ok"
        if isinstance(a, Exception):
            raise a
        return a() if callable(a) else a

    def add(self, **over):
        code, out = self.w.add({"kind": "title", "prompt": "secret words", **over})
        self.assertEqual((code, out["state"]), (200, "waiting"))
        return out["id"]

    def get(self, wid):
        return self.w.get(wid)[1]

    def test_does_a_job(self):
        wid = self.add(system="Be short")
        self.assertRegex(wid, ogw.WORK_ID)
        self.answers = ["<think>hmm\nwell</think>\n A title "]
        self.assertEqual(self.w.tick(), "done")
        self.assertEqual(self.get(wid), {"id": wid, "state": "done", "text": "A title", "model": "llama3.2:3b", "ms": 2000})
        self.assertEqual(self.asked[0][1], [{"role": "system", "content": "Be short"}, {"role": "user", "content": "secret words"}])
        self.assertEqual(self.w.view(), {"waiting": 0, "doing": None, "done_today": 1})
        self.assertEqual(self.w.tick(), "empty")
        self.assertNotIn("secret", str(self.w.jobs) + str(self.logged))
        self.t += 86400
        self.assertEqual(self.w.view()["done_today"], 0)

    def test_only_clean_jobs(self):
        deep = {}
        for _ in range(100_000):
            deep = {"a": deep}
        for bad in (None, [], {}, {"kind": "image", "prompt": "x"}, {"kind": ["title"], "prompt": "x"}, {"kind": "title"},
                    {"kind": "title", "prompt": "  "}, {"kind": "title", "prompt": "x" * 12_001}, {"kind": "title", "prompt": 5},
                    {"kind": "title", "prompt": "x", "system": "x" * 4001}, {"kind": "title", "prompt": "x", "system": {}},
                    *({"kind": "title", "prompt": "x", "max_tokens": n} for n in (0, -1, "9", True, 1.5)),
                    *({"kind": "json", "prompt": "x", "schema": s} for s in ("x", [], {"a": "x" * 9000}, deep))):
            self.assertEqual(self.w.add(bad)[0], 400)
        self.assertEqual(self.w.view()["waiting"], 0)
        self.add(max_tokens=99999); self.add(); self.w.tick(); self.w.tick()
        self.assertEqual([a[2] for a in self.asked], [ogw.TOKENS_MAX, ogw.TOKENS["title"]])

    def test_full_line_and_order(self):
        ids = [self.add(prompt=str(i)) for i in range(ogw.WAIT_MAX)]
        self.assertEqual(self.w.add({"kind": "title", "prompt": "x"})[0], 429)
        self.w.cancel(ids[0]); self.add(prompt="last")
        while self.w.tick() != "empty":
            pass
        self.assertEqual([a[1][0]["content"] for a in self.asked], [str(i) for i in range(1, 20)] + ["last"])

    def test_the_signal_engine_goes_first(self):
        wid = self.add(); self.is_busy = True
        self.assertEqual(self.w.tick(), "busy")
        self.t += 600
        self.assertEqual((self.w.tick(), self.get(wid)["state"]), ("busy", "waiting"))
        self.t += 1
        self.assertEqual(self.w.tick(), "empty")
        self.assertEqual(self.get(wid)["state"], "failed"); self.assertIn("busy", self.get(wid)["error"])
        self.assertEqual(self.asked, [])
        self.add()
        self.w.busy = lambda: 1 / 0  # can't tell: treated as busy
        self.assertEqual(self.w.tick(), "busy")

    def test_picks_a_small_model(self):
        self.assertEqual(ogw.pick_model("json", ALL), "qwen2.5-coder:3b")
        self.assertEqual(ogw.pick_model("sort", ["phi4-mini:latest", "qwen2.5:1.5b"]), "phi4-mini:latest")
        self.assertEqual(ogw.pick_model("text", ["qwen2.5:1.5b", "qwen2.5-coder:14b"]), "qwen2.5:1.5b")
        self.assertIsNone(ogw.pick_model("text", ["qwen2.5-coder:14b", "gpt-oss:20b", "qwen3:4b-thinking"]))
        for kind, names in ogw.MODELS.items():
            self.assertEqual(len(set(names)), 6, kind)
            self.assertNotIn(ogw.ENGINE_MODEL, names)
        self.assertEqual(set(ogw.TOKENS), set(ogw.MODELS))

    def test_no_models(self):
        wid = self.add(); self.installed = []
        self.assertEqual(self.w.tick(), "no_models")
        self.w.models = lambda: 1 / 0
        self.assertEqual(self.w.tick(), "no_models")
        self.t += 601
        self.assertIn("didn't answer", self.get(wid)["error"])
        self.w.models = lambda: ["qwen2.5-coder:14b"]
        wid = self.add()
        self.assertEqual(self.w.tick(), "failed")
        self.assertIn("none of its small models", self.get(wid)["error"])

    def test_json_is_checked_and_tried_once_more(self):
        a = self.add(kind="json", schema=SCHEMA); b = self.add()
        self.answers = ["Sure!", 'Here:\n```json\n{"n": 3, "tags": ["é"]}\n```']
        self.assertEqual(self.w.tick(), "retry")
        self.assertEqual((self.get(a)["state"], self.get(b)["state"]), ("waiting", "waiting"))
        self.is_busy = True; self.assertEqual(self.w.tick(), "busy"); self.is_busy = False  # the engine may go in between
        self.assertEqual(self.w.tick(), "done")  # still first in line
        self.assertEqual(json.loads(self.get(a)["text"]), {"n": 3, "tags": ["é"]})
        self.assertEqual((self.get(a)["ms"], self.asked[0][3]), (4000, SCHEMA))
        self.assertIn("JSON only", self.asked[0][1][0]["content"])
        self.w.tick()
        c = self.add(kind="title", schema=SCHEMA); self.answers = ['{"n": "3"}', '{"m": 3}', "never asked"]
        self.assertEqual((self.w.tick(), self.w.tick(), self.w.tick()), ("retry", "failed", "empty"))
        self.assertIn("right parts", self.get(c)["error"])

    def test_reading_answers(self):
        self.assertEqual(ogw.plain("<think>cut off in the mid"), "")
        self.assertEqual(ogw.plain("no opening tag</think>Hi"), "Hi")
        self.assertEqual(ogw.plain(None), "")
        self.assertEqual(ogw.check("[1, 2]", "json", None), ("[1, 2]", ""))
        for bad in ("5", "[NaN]", "[1e999]", "{'a': 1}", "[" * 100_000, "{ no", ""):
            self.assertTrue(ogw.check(bad, "json", None)[1], bad[:20])
        fit = ogw.fits
        self.assertTrue(fit(2.0, {"type": "integer"})); self.assertFalse(fit(True, {"type": "number"}))
        self.assertTrue(fit(None, {"type": ["string", "null"]})); self.assertFalse(fit("c", {"enum": ["a", "b"]}))
        self.assertFalse(fit({"tags": [1], "n": 1}, SCHEMA)); self.assertTrue(fit({"n": 1, "more": 1}, SCHEMA))
        self.assertTrue(fit(1, {"type": 5, "enum": 3, "required": 1, "properties": [], "items": 4}))  # a silly schema never breaks it
        self.assertTrue(fit(float("inf"), {"type": "number"})); self.assertFalse(fit(float("inf"), {"type": "integer"}))

    def test_a_model_that_breaks(self):
        wid = self.add(); self.answers = [RuntimeError("500: secret words")]
        self.assertEqual(self.w.tick(), "failed")
        self.assertIn("RuntimeError", self.get(wid)["error"])
        self.assertNotIn("secret", str(self.get(wid)) + str(self.logged))
        wid = self.add(); self.answers = ["<think>only thinking", "fine"]
        self.assertEqual((self.w.tick(), self.w.tick(), self.get(wid)["text"]), ("retry", "done", "fine"))

    def test_cancel_and_the_hour(self):
        a, b = self.add(), self.add()
        self.assertEqual(self.w.cancel(a), (200, {"id": a, "state": "cancelled"}))
        self.assertEqual(self.w.cancel(a)[0], 200)
        self.assertEqual(self.w.tick(), "done"); self.assertEqual(len(self.asked), 1)
        self.assertEqual((self.w.cancel(b)[0], self.w.cancel("nope")[0], self.w.get(None)[0]), (409, 404, 404))
        self.t += 3500; self.assertEqual(self.w.get(b)[0], 200)
        self.t += 200; self.assertEqual(self.w.get(b)[0], 404)
        for _ in range(ogw.KEEP_MAX + 30):
            self.add(); self.w.tick()
        self.w.view()
        self.assertEqual(len(self.w.jobs), ogw.KEEP_MAX)

    def test_everything_answers_while_the_model_works(self):
        started, go = threading.Event(), threading.Event()
        self.answers = [lambda: (started.set(), go.wait(5), "Sure, not JSON")[2]]
        wid = self.add(kind="json"); out = []
        th = threading.Thread(target=lambda: out.append(self.w.tick()))
        th.start(); self.assertTrue(started.wait(5))
        later = self.add()
        self.assertEqual((self.get(wid)["state"], self.w.tick(), self.w.view()["doing"]), ("working", "working", "json"))
        self.assertEqual(self.w.cancel(wid)[1]["state"], "cancelled")
        self.assertEqual((self.w.tick(), self.w.view()["doing"]), ("working", "json"))  # the processor is still on it
        go.set(); th.join(5)
        self.assertEqual((out, self.get(wid)), (["cancelled"], {"id": wid, "state": "cancelled", "model": "qwen2.5-coder:3b"}))
        self.assertEqual((self.w.tick(), self.get(later)["state"], self.w.view()["doing"]), ("done", "done", None))

    def test_many_at_once(self):
        got, stop = [], threading.Event()
        runner = [threading.Thread(target=lambda: [self.w.tick() for _ in iter(lambda: stop.wait(0.001), True)]) for _ in range(3)]
        senders = [threading.Thread(target=lambda: got.extend(self.w.add({"kind": "sort", "prompt": "x"}) for _ in range(30))) for _ in range(4)]
        for th in runner + senders: th.start()  # noqa: E701
        for th in senders: th.join()  # noqa: E701
        stop.set()
        for th in runner: th.join()  # noqa: E701
        while self.w.tick() != "empty":
            pass
        taken = sum(code == 200 for code, _ in got)
        self.assertEqual((len(self.asked), self.w.view()["done_today"]), (taken, taken))


if __name__ == "__main__":
    unittest.main()
