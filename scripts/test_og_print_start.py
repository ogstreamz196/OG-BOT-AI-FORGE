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
    d.start_make = lambda m, stopped=None: (seen.setdefault("make", m), (200, {"id": "x"}))[1]
    return d, seen


PLAN = {"photos": [{"id": "front", "file": "f.png", "cut": "f-cut.png", "label": "Front"}],
        "cutout": {"1": {}}, "shapes": [[{"1": {}}]], "height_mm": 100, "printer": "h3c"}


class StartRouting(unittest.TestCase):
    def test_make_plan_goes_to_the_maker(self):
        d, seen = desk()
        self.assertEqual(d.start({"make": PLAN, "session": "s"})[0], 200)
        self.assertEqual(seen["make"]["printer"], "h3c")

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

    def test_a_wrong_printer_still_names_the_printers(self):
        d, _ = desk()
        code, body = d.start({"printer": "bambu", "height_mm": 100, "url": "https://x"})
        self.assertEqual(code, 400)
        self.assertIn("printer must be", body["error"])


if __name__ == "__main__":
    unittest.main()
