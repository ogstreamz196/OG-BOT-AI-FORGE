"""Print 3D knows what the object is (kit 1.9.42): real proportions, the try closest to the photos, drawn sides, colours kept."""
import json
import os
import tempfile
import types
import unittest
from unittest import mock

import og_print as o

try:
    import manifold3d  # noqa: F401
    import numpy as np
    import trimesh
    from PIL import Image
    MESH = True
except ImportError:
    MESH = False

REAL = [1663, 2695, 1555]  # a smart car: width, length, height


def car_points(skip=(), long=4.6, wide=1.9, nose=0.0):
    """Points of a simple car: a body off the ground on four wheels. `nose`: how far the front end dips (radians)."""
    import numpy as np
    pts = [(x, y, z) for x in (-long / 2, 0, long / 2) for y in (-wide / 2, wide / 2) for z in (0.3, 1.3)]
    pts += [(a * long * 0.32, b * wide * 0.42, 0.0) for a in (-1, 1) for b in (-1, 1) if (a, b) not in skip]
    v = np.array(pts, float)
    c, s = np.cos(nose), np.sin(nose)
    return v @ np.array([[c, 0, -s], [0, 1, 0], [s, 0, c]]).T


@unittest.skipUnless(MESH, "needs the 3D tools")
class Cars(unittest.TestCase):
    """Kit 1.9.52: the print test passed a car that stood twisted with its back wheels in the air."""
    def test_good_cars_pass(self):
        self.assertEqual(o.car_faults(car_points()), [])
        self.assertEqual(o.car_faults(car_points(long=2.7, wide=1.66)), [])     # a Smart
        self.assertEqual(o.car_faults(car_points()[:, [1, 0, 2]]), [])          # nose along y

    def test_missing_wheel_tilt_and_twist_fail(self):
        self.assertIn("1 of the car's 4 wheels is", o.car_faults(car_points(skip=((1, 1),)))[0])
        self.assertIn("2 of the car's 4 wheels are", o.car_faults(car_points(nose=0.15))[0])
        self.assertIn("twisted", o.car_faults(car_points(long=2.0, wide=1.9))[0])

    def test_a_queued_job_uses_the_drawn_plan_only_where_it_can(self):
        plain = {"photos": [{"id": "front"}], "shapes": [[{}]], "cutout": {}, "car": True}
        for edit, answer in ((True, "send 1 to 5 photos, the cut-out and 1 to 5 tries"), (False, "unexpected photo names")):
            d = o.PrintDesk.__new__(o.PrintDesk)
            d.status = lambda edit=edit: {"edit": edit}
            code, got = d.start_make({**plain, "drawn": {"photos": []}})   # which plan it read shows in what it complains about
            self.assertEqual((code, got["error"]), (400, answer))


class Rules(unittest.TestCase):
    def test_real_size_is_checked(self):
        self.assertEqual(o.read_real(REAL), [1663.0, 2695.0, 1555.0])
        for bad in (None, [], [1, 2], ["a", 1, 1], [0, 1, 1], [1, 1, 100]):
            self.assertIsNone(o.read_real(bad), bad)

    def test_a_squashed_length_is_put_back(self):
        (x, y), wrong = o.fit_real([1663, 1700, 1555], [REAL], True)
        self.assertEqual(x, 1.0)
        self.assertAlmostEqual(y, 2695 / 1700, 3)
        self.assertFalse(wrong)
        self.assertEqual(o.fit_real([1700, 2700, 1555], [REAL], True), ((1.0, 1.0), False))  # close enough: left alone
        self.assertEqual(o.fit_real([2695, 1663, 1555], [REAL], False), ((1.0, 1.0), False))  # standing sideways
        self.assertTrue(o.fit_real([1663, 700, 1555], [REAL], True)[1])  # flat as a board: the wrong shape

    def test_the_middle_answer_wins(self):
        looked, recalled = [1360, 2480, 1570], [1730, 2980, 1480]  # what the vision model really said about a Smart (1.07, 1.73)
        w, l, _ = o.settle_size([looked, recalled], (1.11, 1.79))
        self.assertAlmostEqual(w, 1.11, 2)
        self.assertAlmostEqual(l, 1.79, 2)
        self.assertEqual(o.settle_size([REAL], (9, 9))[0], 1663 / 1555)  # typed by the owner: believed
        self.assertEqual(o.read_sizes([looked, [0, 1, 1]]), [[float(x) for x in looked]])
        self.assertEqual((o.read_sizes(None), len(o.read_sizes(REAL))), ([], 1))
        self.assertEqual(o.fit_real([1.1, 1.8, 1], [looked, recalled], False)[0], (1.0, 1.0))  # a good shape stays as it is
        self.assertGreater(o.fit_real([1.1, 1.1, 1], [looked, recalled], False)[0][1], 1.4)  # a squashed one doesn't

    def test_the_try_that_looks_like_the_photos_wins(self):
        good, squashed = {"ok": True, "match": 0.88}, {"ok": True, "match": 0.6}
        broken, far = {"ok": False, "match": 0.95, "reasons": ["x"]}, {"ok": True, "match": 0.9, "wrong_shape": True}
        self.assertEqual(max([squashed, broken, far, good], key=o.try_score), good)

    def test_drawn_sides_run_first_and_are_drawn_again_when_wrong(self):
        with tempfile.TemporaryDirectory() as d:
            desk = o.PrintDesk.__new__(o.PrintDesk)
            desk.comfy, desk.jobs, desk.poll_s = d, {"j": {"state": "running"}}, 0
            os.makedirs(os.path.join(d, "input"))
            os.makedirs(os.path.join(d, "temp"))
            for n in ("temp/x.png", "input/og-print-abcd-front.png"):
                open(os.path.join(d, n), "w").close()
            ran, specs = [], []

            def comfy(jid, graph, label, stopped, stage="shape"):
                ran.append((graph, label))
                pic = {"images": [{"filename": "x.png", "subfolder": "", "type": "temp"}]}
                return {"error": None, "history": {"outputs": {"save": pic, "mask0": pic, "mask1": pic}}}

            def run(args, timeout):
                if "--cut" not in args:
                    raise RuntimeError("far enough")
                with open(args[1], encoding="utf-8") as f:
                    specs.append(json.load(f))
                first = len(specs) == 1
                return types.SimpleNamespace(stdout=json.dumps({"ok": not first, "redraw": first, "error": "odd" if first else "", "notes": []}), stderr="", returncode=0)

            desk._comfy_run, desk._run = comfy, run
            desk.dir = lambda jid: d
            photos = [{"id": "front", "file": "og-print-abcd-front.png", "cut": "og-print-abcd-front-cut.png"},
                      {"id": "left", "file": "og-print-abcdai-left.png", "cut": "og-print-abcd-left-cut.png", "drawn": True, "mirror": True}]
            m = {"photos": photos, "real": REAL, "cutout": {"cut": 1}, "draw": [{"id": "left", "label": "Side", "file": "og-print-abcdai-left.png", "graphs": [{"a": 1}, {"a": 2}]}]}
            for go in (0, 1):
                desk._draw("j", m["draw"][0], go, "Drawing", lambda: False)
                got = desk._cut("j", m, photos, o.read_sizes(REAL), d, go == 1, lambda: False)
            self.assertTrue(got["ok"])
            self.assertEqual([g for g, _ in ran], [{"a": 1}, {"cut": 1}, {"a": 2}, {"cut": 1}])
            front, left = specs[1]
            self.assertFalse(front["drawn"])  # a real photo is never stretched
            self.assertEqual((left["drawn"], left["side"], left["sizes"]), (True, "left", [[1663.0, 2695.0, 1555.0]]))
            self.assertTrue(left["mirror"] and left["last"])
            self.assertTrue(left["view"].endswith("view-left.png"))


@unittest.skipUnless(MESH, "needs the mesh tools")
class Shapes(unittest.TestCase):
    def car(self):
        b = trimesh.creation.box
        return trimesh.boolean.union([b((1600, 2695, 800)), b((1300, 1500, 900)).apply_translation((0, 350, 700))])

    def prepare(self, mesh, d, **k):
        v = mesh.vertices
        src = os.path.join(d, "a.glb")
        trimesh.Trimesh(np.column_stack([v[:, 0], v[:, 2], -v[:, 1]]), mesh.faces).export(src)
        return o.prepare(src, os.path.join(d, "out"), 100, "h3c", **k)

    def test_a_squashed_car_comes_out_like_the_real_one(self):
        car = self.car()
        real = [float(x) for x in car.extents]
        with tempfile.TemporaryDirectory() as d:
            for turn, side in enumerate(o.SIDES):
                grid, wide = o.outline(car.vertices, car.faces, turn, 128)
                rgba = np.zeros((128, 128, 4), np.uint8)
                rgba[..., 3] = grid * 255
                Image.fromarray(rgba).resize((round(300 * wide), 300)).save(os.path.join(d, f"view-{side}.png"))
            squashed = car.copy().apply_scale((1, 0.62, 1))
            before = self.prepare(squashed, d, views=d)
            after = self.prepare(squashed, d, real=real, posed=True, views=d)
            self.assertLess(before["match"], 0.85)
            self.assertGreater(after["match"], 0.93)
            w, l, h = after["size_mm"]
            self.assertAlmostEqual(l / h, real[1] / real[2], 2)
            self.assertTrue(after["ok"])
            angled = car.copy().apply_transform(trimesh.transformations.rotation_matrix(0.6, (0, 0, 1)))
            w, l, h = self.prepare(angled, d, real=real)["size_mm"]
            self.assertAlmostEqual(l / w, real[1] / real[0], 1)

    def test_drawn_side_gets_the_real_shape_and_the_photo_keeps_its_own(self):
        with tempfile.TemporaryDirectory() as d:
            at = lambda n: os.path.join(d, n)  # noqa: E731
            im, mask = Image.new("RGB", (400, 400), "white"), Image.new("L", (400, 400))
            mask.paste(255, (50, 100, 350, 300))
            im.save(at("p.png")), mask.save(at("m.png"))
            one = {"photo": at("p.png"), "mask": at("m.png"), "label": "Side", "out": at("c.png"), "view": at("v.png"), "side": "left", "drawn": True}
            self.assertTrue(o.cut_photos([{**one, "sizes": [1000, 1800, 1000]}])["ok"])
            with Image.open(at("v.png")) as v:
                self.assertAlmostEqual(v.width / v.height, 1.8, 1)
                self.assertEqual(v.mode, "RGBA")
            r = o.cut_photos([{**one, "sizes": [1000, 4000, 1000]}])
            self.assertTrue(r.get("redraw"))
            self.assertTrue(o.cut_photos([{**one, "sizes": [1000, 4000, 1000], "last": True}])["ok"])


if __name__ == "__main__":
    unittest.main()
