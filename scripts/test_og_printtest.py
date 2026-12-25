"""Self-test for the one-time print test (kit 1.9.49):  python -m unittest scripts/test_og_printtest.py"""
import importlib.util, os, tempfile, time, unittest


def load(name, file):
    spec = importlib.util.spec_from_file_location(name, os.path.join(os.path.dirname(__file__), file))
    m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
    return m


t, o = load("opt", "og_printtest.py"), load("opt_print", "og_print.py")


class Desk:
    def __init__(self, reports, missing=()):
        self.comfy, self.out, self.python = tempfile.mkdtemp(), tempfile.mkdtemp(), "none"
        os.makedirs(os.path.join(self.comfy, "input"))
        self.reports, self.gone, self.made = list(reports), list(missing), []

    def busy(self): return False
    def missing(self): return self.gone
    def tools_ready(self): return True

    def start_make(self, m, stopped):
        self.made.append(m)
        return 200, {"id": str(len(self.made))}

    def job(self, jid): return {"state": "done", "report": self.reports[int(jid) - 1]}


def test_of(desk, gate="go", here=None):
    calls = []
    return t.PrintTest(here or tempfile.mkdtemp(), lambda: desk, lambda u: calls.append(u) or b"picture", lambda: gate, lambda: None,
                       lambda: False, log=lambda *_: None), calls


class PrintTestTests(unittest.TestCase):
    def test_the_plan_is_one_the_print_desk_accepts(self):
        p = t.plan("testcar", 45)
        self.assertTrue(all(o.MAKE_NAME.match(p["photos"][0][k]) for k in ("file", "cut")))
        self.assertEqual(p["cutout"]["load0"]["inputs"]["image"], p["photos"][0]["file"])
        full, medium = p["shapes"][1]
        self.assertEqual((full["front"]["inputs"]["image"], full["rough"]["inputs"]["seed"]), (p["photos"][0]["cut"], 23))
        self.assertEqual((full["up"]["inputs"]["target_resolution"], medium["up"]["inputs"]["target_resolution"]), (1536, 1024))
        for name, _, _ in t.ITEMS:
            self.assertTrue(o.MAKE_NAME.match(f"og-print-test{name[:8]}-front.png"), name)

    def test_makes_each_product_once_and_remembers(self):
        desk, here = Desk([{"ok": True, "volume_cm3": 5}, {"ok": False, "reasons": ["thin"]}] + [{"ok": True}] * 3), tempfile.mkdtemp()
        test, urls = test_of(desk, here=here)
        while test.step():
            pass
        self.assertTrue(test.finished())
        self.assertEqual((len(desk.made), len(urls)), (5, 5))
        self.assertTrue(all(u.startswith("https://print.ogbot.co.uk/img/") for u in urls))  # never a customer's photo
        s = test.status()
        self.assertEqual((s["note"], s["items"]["corgi"]["volume_cm3"], s["items"]["car"]["ok"]), ("done", 5, False))
        self.assertTrue(test_of(desk, here=here)[0].finished())  # a restart doesn't start over

    def test_waits_and_never_downloads_models(self):
        test, _ = test_of(Desk([]), gate="waiting until the AI is free")
        self.assertFalse(test.step())
        self.assertEqual(test.status()["note"], "waiting until the AI is free")
        test, _ = test_of(Desk([], missing=[("vae", "trellis.safetensors")]))
        self.assertFalse(test.step())
        self.assertIn("isn't set up", test.status()["note"])

    def test_a_failure_gets_one_more_go_and_the_off_switch_costs_nothing(self):
        test, _ = test_of(Desk([]))
        test.fetch = lambda u: (_ for _ in ()).throw(OSError("no internet"))
        n = 0
        while test.step():
            n += 1
        self.assertEqual((n, test.status()["items"]["corgi"]["error"]), (10, "no internet"))
        test, _ = test_of(Desk([{"ok": False, "status": "stopped"}]))
        test.step()
        self.assertEqual(test.data["items"]["corgi"]["goes"], 0)

    def test_pictures_leave_the_report_after_a_while(self):
        test, _ = test_of(Desk([]))
        test.data.update(items={"corgi": {"ok": True, "picture": "x"}}, at=time.time())
        self.assertIn("picture", test.status()["items"]["corgi"])
        test.data["at"] -= t.SHOW_PICTURES_S + 1
        self.assertNotIn("picture", test.status()["items"]["corgi"])

    def test_only_runs_when_the_card_is_free(self):
        s = load("opt_server", "og-drive-server.py")
        go = dict(now=10_000.0, docked=True, forge_off=False, online=True, comfy_up=True, rendering=False, used={"ollama": 0.0}, quiet_s=600)
        self.assertEqual(s.print_test_gate(**go), "go")
        for change in ({"docked": False}, {"forge_off": True}, {"online": False}, {"comfy_up": False}, {"rendering": True}, {"used": {"ollama": 9_900.0}}, {"gpu_pct": 60}):
            self.assertNotEqual(s.print_test_gate(**{**go, **change}), "go", change)


if __name__ == "__main__":
    unittest.main()
