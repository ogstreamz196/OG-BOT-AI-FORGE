"""Self-test for og_brain.py (which PC is in charge):  python -m unittest scripts/test_og_brain.py"""
import importlib.util, os, random, unittest

spec = importlib.util.spec_from_file_location("ogb", os.path.join(os.path.dirname(__file__), "og_brain.py"))
ogb = importlib.util.module_from_spec(spec); spec.loader.exec_module(ogb)
quiet = lambda *_: None  # noqa: E731
TTL = 90


class Clock:
    def __init__(self, t=1_800_000_000.0):
        self.t = t

    def __call__(self):
        return self.t


def peer(pid="pocket", at=0.0, **over):
    return {"id": pid, "gpu": None, "off": None, "card": None, "at": at, **over}


INTEL = [peer("intel", gpu=False, off=False)]


class Home:
    """Both PCs, one-second steps. The Intel's clock is an hour out. Hellos go every 20 s and within 2 s of a change."""
    def __init__(self):
        self.t, self.up, self.wifi, self.lose = 0, {"pocket": True, "intel": True}, True, lambda t: False
        self.gpu, self.off, self.log = False, False, []
        self.skew = {"pocket": 0.0, "intel": 3600.0}
        self.brains, self.heard, self.said = {}, {}, {}
        for m in self.up:
            self.boot(m)

    def boot(self, m):
        self.brains[m] = ogb.Brain(m, clock=lambda: 1_800_000_000.0 + self.t + self.skew[m], log=quiet)
        self.heard[m], self.said[m], self.up[m] = {}, (None, -99), True

    def run(self, seconds):
        for _ in range(seconds):
            self.t += 1
            for m, b in self.brains.items():
                if not self.up[m]:
                    continue
                now, other = b.clock(), "intel" if m == "pocket" else "pocket"
                if (self.t + (m == "intel") * 2) % 5 == 0:
                    b.update(self.gpu and m == "pocket", self.off and m == "pocket",
                             [dict(p) for p in self.heard[m].values() if now - p["at"] <= TTL])
                hello, (last, at) = b.hello(), self.said[m]
                if self.t % 2 == 0 and (hello != last or self.t - at >= 20):
                    self.said[m] = (hello, self.t)
                    if self.up[other] and self.wifi and not self.lose(self.t):
                        self.heard[other][m] = {"id": m, "card": None, **hello, "at": self.brains[other].clock()}
            self.log.append(tuple(self.up[m] and self.brains[m].view()["leads"] for m in ("pocket", "intel")))

    def leads(self):
        return "".join(m[0] for m in ("pocket", "intel") if self.brains[m].view()["leads"])


class PocketTests(unittest.TestCase):
    def setUp(self):
        self.c = Clock()
        self.b = ogb.Brain("pocket", clock=self.c, log=quiet)

    def go(self, dt, gpu, off=False, peers=INTEL):
        self.c.t += dt
        return self.b.update(gpu, off, peers)

    def test_takes_over_only_after_a_steady_dock_and_lets_go_at_once(self):
        self.assertEqual(self.go(0, False)["leader"], "intel")
        self.assertIn("isn't docked", self.b.view()["why"])
        v = self.go(5, True)
        self.assertEqual((v["leader"], v["leads"]), ("intel", False))
        self.assertIn("few seconds", v["why"])
        self.assertFalse(self.go(19, True)["leads"])
        self.assertEqual(self.b.hello(), {"gpu": True, "off": False, "leader": "intel"})
        v = self.go(1, True)
        self.assertEqual((v["leader"], v["leads"], v["mode"], v["workers"], v["since"]), ("pocket", True, "beast", ["intel"], self.c.t))
        self.assertEqual(self.b.hello()["leader"], "pocket")
        since = v["since"]
        self.assertEqual(self.go(500, True)["since"], since)
        self.assertFalse(self.go(1, False)["leads"])
        self.assertEqual(self.b.hello(), {"gpu": False, "off": False, "leader": "intel"})

    def test_a_loose_plug_never_gets_it_in_charge(self):
        for i in range(60):
            self.assertFalse(self.go(5, i % 3 != 0)["leads"])  # out again every 15 s
        self.assertIsNone(self.b.take_event())

    def test_game_mode_lets_go_and_waits_again(self):
        self.go(0, True); self.assertTrue(self.go(20, True)["leads"])
        v = self.go(1, True, off=True)
        self.assertEqual((v["leader"], v["workers"]), ("intel", []))
        self.assertIn("switched off", v["why"])
        self.assertTrue(self.b.hello()["off"])
        self.assertFalse(self.go(5, True)["leads"])
        self.assertTrue(self.go(20, True)["leads"])

    def test_away_from_home(self):
        self.assertEqual(self.go(0, False, peers=[])["mode"], "intel")  # just started: listening
        self.assertIn("just started", self.b.view()["why"])
        self.assertIsNone(self.b.take_event())
        v = self.go(25, False, peers=[])
        self.assertEqual((v["leader"], v["leads"], v["mode"], v["workers"]), ("pocket", True, "solo", []))
        self.assertEqual(self.b.hello()["leader"], "intel")  # nobody has to step back for it
        self.assertEqual(self.go(5, False)["leader"], "intel")  # home again
        self.assertEqual(self.go(5, False, peers=[])["mode"], "solo")  # silence later on: at once
        self.go(5, True, peers=[]); v = self.go(20, True, peers=[])
        self.assertEqual((v["leader"], v["mode"]), ("pocket", "beast"))

    def test_clock_set_back_or_forward(self):
        self.go(0, True); self.go(10, True)
        self.assertFalse(self.go(-3600, True)["leads"])
        self.assertFalse(self.go(10, True)["leads"])
        self.assertTrue(self.go(10, True)["leads"])
        self.assertTrue(self.go(-3600, True)["leads"])  # in charge already: stays

    def test_events_once_per_change(self):
        self.go(0, True); self.assertIsNone(self.b.take_event())
        self.go(20, True)
        self.assertEqual([self.b.take_event(), self.b.take_event()], ["leading", None])
        self.go(5, False)
        self.assertEqual([self.b.take_event(), self.b.take_event()], ["following", None])


class IntelTests(unittest.TestCase):
    def setUp(self):
        self.c = Clock()
        self.b = ogb.Brain("intel", clock=self.c, log=quiet)

    def go(self, dt, *peers):
        self.c.t += dt
        return self.b.update(False, False, list(peers))

    def test_alone_it_leads_from_the_first_moment(self):
        v = self.go(0)
        self.assertEqual((v["leader"], v["leads"], v["mode"], v["workers"]), ("intel", True, "solo", []))
        self.assertIsNone(self.b.take_event())

    def test_believes_the_pocket_but_checks_the_facts(self):
        says = lambda **k: peer(gpu=True, off=False, card="", leader="pocket", **k)  # noqa: E731
        v = self.go(0, says(at=self.c.t))
        self.assertEqual((v["leader"], v["mode"], v["workers"]), ("pocket", "beast", ["intel"]))
        self.assertEqual(self.b.take_event(), "following")
        self.assertEqual(self.go(5, {**says(), "gpu": False})["leader"], "intel")
        self.assertEqual(self.go(5, says())["leader"], "pocket")
        self.assertEqual(self.go(5, {**says(), "off": True})["leader"], "intel")
        self.go(5, says())
        self.assertEqual(self.go(5)["leader"], "intel")  # silence
        self.assertIn("isn't on the home Wi-Fi", self.b.view()["why"])
        v = self.go(500, peer(gpu=True, off=False, leader="intel"))  # not steady yet, by its own count
        self.assertEqual((v["leader"], v["workers"]), ("intel", ["pocket"]))

    def test_an_older_kit_is_read_from_its_card(self):
        self.assertEqual(ogb.facts(peer(card="")), (True, False))
        self.assertEqual(ogb.facts(peer(card="rendering")), (True, False))
        self.assertEqual(ogb.facts(peer(card="in game mode")), (True, True))
        self.assertEqual(ogb.facts(peer()), (False, False))
        self.assertEqual(ogb.facts(peer(gpu=False, off=False, card="")), (False, False))
        self.assertTrue(self.go(0, peer(at=self.c.t, card=""))["leads"])
        self.assertTrue(self.go(15, peer(at=self.c.t, card=""))["leads"])
        self.assertEqual(self.go(5, peer(at=self.c.t, card="rendering"))["leader"], "pocket")
        self.assertEqual(self.go(5, peer(at=self.c.t, card="in game mode"))["leader"], "intel")
        self.go(5, peer(at=self.c.t, card=""))
        self.assertTrue(self.go(5, peer(at=self.c.t))["leads"])  # undocked: the wait starts over
        self.assertTrue(self.go(15, peer(at=self.c.t, card=""))["leads"])

    def test_why_is_the_same_on_both(self):
        for gpu, off in ((False, False), (True, True), (True, False)):
            p, i = ogb.Brain("pocket", self.c, quiet), ogb.Brain("intel", self.c, quiet)
            a = p.update(gpu, off, INTEL)
            b = i.update(False, False, [peer(at=self.c.t, **p.hello())])
            self.assertEqual({**a, "me": 0, "leads": 0}, {**b, "me": 0, "leads": 0})


class BothTests(unittest.TestCase):
    def test_dock_undock_and_redock(self):
        h = Home(); h.run(60)
        self.assertEqual(h.leads(), "i")
        h.gpu = True; h.run(15); self.assertEqual(h.leads(), "i")
        h.run(25); self.assertEqual(h.leads(), "p")
        h.gpu = False; h.run(12); self.assertEqual(h.leads(), "i")
        h.gpu = True; h.run(6); h.gpu = False; h.run(6); h.gpu = True
        h.run(14); self.assertEqual(h.leads(), "i")
        h.run(30); self.assertEqual(h.leads(), "p")
        self.assertLessEqual(sum(a and b for a, b in h.log[30:]), 16)  # two take-overs, a hello each

    def test_lost_hellos_change_nothing(self):
        h = Home(); h.gpu = True; h.run(60)
        h.lose = lambda t: (t // 20) % 3 != 0  # two in three lost
        before = len(h.log); h.run(600)
        self.assertEqual(set(h.log[before:]), {(True, False)})

    def test_wifi_gone_then_back(self):
        h = Home(); h.gpu = True; h.run(60)
        h.wifi = False; h.run(100); self.assertEqual(h.leads(), "pi")  # each works on its own
        h.wifi = True; h.run(30); self.assertEqual(h.leads(), "p")

    def test_restarts(self):
        h = Home(); h.run(60)
        for m in ("pocket", "intel"):  # undocked: the Intel leads throughout
            before = len(h.log); h.boot(m); h.run(60)
            self.assertEqual(set(h.log[before:]), {(False, True)})
        h.gpu = True; h.run(60); h.boot("intel"); h.run(30)
        self.assertEqual(h.leads(), "p")
        h.boot("pocket"); h.run(12); self.assertEqual(h.leads(), "i")
        h.run(30); self.assertEqual(h.leads(), "p")
        h.up["pocket"] = False; h.run(100)
        self.assertTrue(h.brains["intel"].view()["leads"])

    def test_any_mess_settles_on_one(self):
        rnd = random.Random(5080)
        for _ in range(60):
            h = Home()
            h.lose = lambda t: rnd.random() < 0.3
            for _ in range(12):
                what = rnd.choice(("gpu", "off", "wifi", "boot"))
                if what == "boot":
                    h.boot(rnd.choice(("pocket", "intel")))
                else:
                    setattr(h, what, not getattr(h, what))
                h.run(rnd.randint(1, 40))
            h.wifi, h.lose = True, lambda t: False
            h.run(60)
            self.assertEqual(h.leads(), "p" if h.gpu and not h.off else "i")
            p, i = (h.brains[m].view() for m in ("pocket", "intel"))
            self.assertEqual((p["leader"], p["mode"], p["workers"], p["why"]), (i["leader"], i["mode"], i["workers"], i["why"]))


if __name__ == "__main__":
    unittest.main()
