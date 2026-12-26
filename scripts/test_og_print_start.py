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
        """The owner, 26 Dec: two prints stopped on "VBAR allocation failed"."""
        def go(answers, fixed):
            desk, ran = og_print.PrintDesk.__new__(og_print.PrintDesk), []
            desk.jobs, desk.log, desk.fix_engine = {"j": {}}, lambda *_: None, lambda since: fixed
            desk._comfy_go = lambda *a: ran.append(1) or {"history": {}, "error": answers[len(ran) - 1]}
            return desk._comfy_run("j", {}, "Building", lambda: False)["error"], len(ran)
        bad = "VBAR allocation failed\n"
        self.assertEqual(go(["", ""], True), ("", 1))
        self.assertEqual(go([bad, ""], True), ("", 2))
        self.assertEqual(go([bad, bad], True), (og_print.STUCK, 2))
        self.assertEqual(go([bad, ""], False), (og_print.STUCK, 1))
        self.assertEqual(go(["CUDA out of memory", ""], True), ("CUDA out of memory", 1))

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
