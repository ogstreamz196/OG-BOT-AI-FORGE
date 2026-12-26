"""Print 3D's /og/print request routing (kit 1.9.35; the owner, 24 Dec: "printer must be..." showed for a make)."""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import og_print  # noqa: E402


def desk():
    d = og_print.PrintDesk(tempfile.mkdtemp(), tempfile.mkdtemp(), lambda *_: None)
    seen = {}
    d.start_make = lambda m, stopped=None, request="": (seen.setdefault("make", m), (200, {"id": "x"}))[1]
    return d, seen


PLAN = {"photos": [{"id": "front", "file": "f.png", "cut": "f-cut.png", "label": "Front"}],
        "cutout": {"1": {}}, "shapes": [[{"1": {}}]], "height_mm": 100, "printer": "h3c"}


class StartRouting(unittest.TestCase):
    def test_make_plan_goes_to_the_maker(self):
        d, seen = desk()
        self.assertEqual(d.start({"make": PLAN, "session": "s"})[0], 200)
        self.assertEqual(seen["make"]["printer"], "h3c")

    def test_a_stuck_engine_is_restarted_and_the_job_run_again(self):
        """The owner, 26 Dec: two prints stopped on "VBAR allocation failed", then one on "not enough memory"."""
        did = []

        def go(answers, fixed):
            desk, ran = og_print.PrintDesk.__new__(og_print.PrintDesk), []
            did.clear()
            desk.jobs, desk.log, desk.fix_engine = {"j": {}}, lambda *_: None, lambda since, why: did.append(why) or fixed
            desk.room = lambda stage, empty: did.append("empty") if empty else None
            desk._comfy_go = lambda *a: ran.append(1) or {"history": {}, "error": answers[len(ran) - 1]}
            return desk._comfy_run("j", {}, "Building", lambda: False)["error"], len(ran)
        bad = "VBAR allocation failed\n"
        self.assertEqual(go(["", ""], True), ("", 1))
        self.assertEqual(go([bad, ""], True), ("", 2))
        self.assertEqual(go([bad] * 3, True), (og_print.STUCK, 3))
        self.assertEqual(go([bad, ""], False), (og_print.STUCK, 1))
        card, ram = "CUDA out of memory", "[enforce fail at alloc_cpu.cpp:117] data. DefaultCPUAllocator: not enough memory: you tried to allocate 12582912 bytes."
        self.assertEqual((go([card, ""], True), did), (("", 2), ["empty"]))                    # everything unloaded, same step again
        self.assertEqual((go([card, card], True), did), ((card, 2), ["empty", "empty"]))       # then the smaller try, from a clean start
        self.assertEqual((go([ram, ""], True), did), (("", 2), ["empty"]))
        self.assertEqual((go([ram, ram, ""], True), did), (("", 3), ["empty", "memory"]))      # then the image engine restarted
        self.assertEqual((go([ram] * 4, True)[1], did), (3, ["empty", "memory", "empty"]))     # never a loop
        self.assertEqual((go([og_print.GONE, ""], True), did), (("", 2), ["memory"]))          # it crashed
        self.assertIn("(RAM)", og_print.memory_words(ram))
        self.assertIn("The card", og_print.memory_words(card))
        self.assertEqual(og_print.memory_words("odd"), "odd")

    def test_a_job_the_image_engine_forgot_is_noticed(self):
        from unittest import mock
        d = og_print.PrintDesk(tempfile.mkdtemp(), tempfile.mkdtemp(), lambda *_: None)
        d.jobs, d.poll_s = {"j": {}}, 0
        with mock.patch.object(og_print, "comfy_json", lambda p, b=None, timeout=30: {"prompt_id": "p"} if p == "/prompt" else {}), \
                mock.patch.object(og_print, "GONE_S", 0.01):
            self.assertEqual(d._comfy_go("j", {}, "Building", lambda: False)["error"], og_print.GONE)
        import urllib.error
        self.assertTrue(og_print.not_running(urllib.error.URLError(ConnectionRefusedError())))
        for busy in (TimeoutError("timed out"), urllib.error.URLError(TimeoutError()), urllib.error.HTTPError("x", 500, "x", None, None)):
            self.assertFalse(og_print.not_running(busy))                 # slow to answer is never "gone"

    def test_jobs_wait_in_line(self):
        """The owner, 26 Dec: "If theres to much going on at once then use a queue system"."""
        import threading
        import time
        d = og_print.PrintDesk(tempfile.mkdtemp(), tempfile.mkdtemp(), lambda *_: None)
        d.python, d.line.look_s = __file__, 0.01
        plan = {**PLAN, "photos": [{"id": "front", "file": "og-print-abc123-front.png", "cut": "og-print-abc123-front-cut.png", "label": "Front"}]}
        go, order, stop, both = threading.Event(), [], set(), []

        def make(jid, *_):
            both.append(d.line.now is not None and len([1 for j in d.jobs.values() if j.get("on")]))
            d.jobs[jid]["on"] = True
            order.append(jid)
            go.wait(5)
            d.jobs[jid] = {"state": "done", "report": {"ok": True}}
        d._make = make

        def until(test):
            end = time.time() + 5
            while not test() and time.time() < end:
                time.sleep(0.005)
            self.assertTrue(test())
        a = d.start({"make": plan})[1]["id"]
        until(lambda: order == [a])
        b = d.start({"make": plan}, lambda: "b" in stop)[1]["id"]
        c = d.start({"make": plan})[1]["id"]
        until(lambda: "2 jobs before it" in d.job(c)["step"])
        self.assertIn("1 job before it", d.job(b)["step"])
        self.assertTrue(d.busy())
        stop.add("b")                                                   # stopped while it waits: it never starts
        until(lambda: d.job(b)["state"] == "done")
        self.assertEqual(d.job(b)["report"]["status"], "stopped")
        until(lambda: "1 job before it" in d.job(c)["step"])
        for _ in range(og_print.LINE_MAX - 1):
            self.assertEqual(d.start({"make": plan})[0], 200)
        self.assertEqual(d.start({"make": plan})[0], 409)               # a full line says so
        go.set()
        until(lambda: d.line.now is None and not d.line.waiting)
        self.assertEqual(order[:2], [a, c])
        self.assertEqual(set(both), {0})                                # never two at once
        until(lambda: not d.busy())

    def test_a_print_that_looks_wrong_is_flagged(self):
        """The owner, 26 Dec: "Yes" to flagging prints that don't look like the photo."""
        self.assertIn("27%", og_print.unlike_note({"ok": True, "match": 0.274}))
        for fine in ({"ok": True, "match": 0.747}, {"ok": True}, {"ok": False, "match": 0.1}):
            self.assertEqual(og_print.unlike_note(fine), "")

    def test_a_plan_without_its_wrapper_still_goes_to_the_maker(self):
        # The Intel's job inbox sent the plan's fields at the top level before kit 1.9.35.
        d, seen = desk()
        self.assertEqual(d.start({**PLAN, "session": "s"})[0], 200)
        self.assertIn("shapes", seen["make"])

    def test_an_empty_request_says_it_arrived_empty(self):
        d, _ = desk()
        code, body = d.start({})
        self.assertEqual(code, 400)
        self.assertIn("empty", body["error"])
        self.assertNotIn("printer must be", body["error"])

    def test_odd_settings_fall_back_to_safe_defaults(self):
        # The owner, 24 Dec: "Do the minimum criteria by default so it never fails".
        ps = og_print.print_settings
        self.assertEqual(ps({}), ("h3c", 100.0))
        self.assertEqual(ps({"printer": "bambu", "height_mm": "abc"}), ("h3c", 100.0))
        self.assertEqual(ps({"printer": "sla", "height_mm": 2}), ("sla", 5.0))
        self.assertEqual(ps({"printer": "h3c_fine", "height_mm": 5000}), ("h3c_fine", 1000.0))
        self.assertEqual(ps({"height_mm": float("nan")}), ("h3c", 100.0))

    def test_a_make_with_no_printer_is_made_for_the_h3c(self):
        # The real maker: settings pass, then it stops only because this test computer has no ComfyUI (503).
        d = og_print.PrintDesk(tempfile.mkdtemp(), tempfile.mkdtemp(), lambda *_: None)
        plan = {k: v for k, v in PLAN.items() if k not in ("printer", "height_mm")}
        plan["photos"] = [{"id": "front", "file": "og-print-abc1-front.png", "cut": "og-print-abc1-front-cut.png", "label": "Front"}]
        code, body = d.start({"make": plan})
        self.assertEqual(code, 503, body)


if __name__ == "__main__":
    unittest.main()
