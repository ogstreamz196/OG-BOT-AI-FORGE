"""Print 3D mends thin and broken shapes instead of stopping (the owner's two failed prints, 24 Dec)."""
import json
import os
import tempfile
import unittest

import og_print

try:
    import numpy as np
    import trimesh
    import manifold3d  # noqa: F401
    import scipy  # noqa: F401
    HAVE = True
except ImportError:
    HAVE = False


@unittest.skipUnless(HAVE, "needs the 3D tools")
class Sturdy(unittest.TestCase):
    def make(self, mesh, **kw):
        with tempfile.TemporaryDirectory() as d:
            src = os.path.join(d, "m.glb")
            mesh.export(src)
            rep = og_print.prepare(src, os.path.join(d, "out"), 100.0, "h3c", up="z", **kw)
            if rep["ok"]:
                self.assertTrue(og_print.slicer_ok(os.path.join(d, "out", "model.stl")))
            return rep

    def test_the_grid_surface_is_a_true_solid(self):
        g = np.indices((30, 30, 30)).astype(float) - 14.5
        v, f = og_print.contour(9 - np.sqrt((g ** 2).sum(0)), (0, 0, 0), 1.0)
        m = og_print.to_manifold(v, f)
        self.assertIsNotNone(m)
        self.assertAlmostEqual(m.volume() / (4 / 3 * np.pi * 9 ** 3), 1.0, delta=0.03)
        rng = np.random.default_rng(3)                          # any mess at all still comes out closed
        for _ in range(3):
            v, f = og_print.contour(rng.normal(size=(9, 9, 9)), (0, 0, 0), 1.0)
            self.assertTrue(trimesh.Trimesh(v, f, process=False).is_watertight)

    def test_thin_panels_are_thickened_not_refused(self):
        body = trimesh.creation.box((60, 100, 60))
        roof = trimesh.creation.box((60, 100, 0.3), trimesh.transformations.translation_matrix((0, 0, 69.85)))
        posts = [trimesh.creation.box((3, 3, 41), trimesh.transformations.translation_matrix((x, y, 49.5))) for x in (-28, 28) for y in (-48, 48)]
        car = trimesh.boolean.union([body, roof, *posts], engine="manifold")
        rep = self.make(car)
        self.assertTrue(rep["ok"], rep["reasons"])
        self.assertGreater(rep["thickened"], 0.05)
        self.assertLessEqual(rep["thin_share"], 0.05)
        self.assertAlmostEqual(rep["size_mm"][2], 100, delta=1.5)

    def test_a_surface_nothing_can_close_is_rebuilt(self):
        ball = trimesh.creation.icosphere(subdivisions=4, radius=20)
        keep = np.random.default_rng(1).random(len(ball.faces)) > 0.03
        ball.update_faces(keep)
        was, og_print.meshfix = og_print.meshfix, lambda v, f: (np.asarray(v), np.asarray(f))
        cells, og_print.REBUILD_CELLS = og_print.REBUILD_CELLS, 110      # quicker, same steps
        try:
            rep = self.make(ball)
        finally:
            og_print.meshfix, og_print.REBUILD_CELLS = was, cells
        self.assertTrue(rep["ok"], rep["reasons"])
        self.assertTrue(rep["rebuilt"])
        self.assertAlmostEqual(rep["volume_cm3"], 523.6, delta=40)


if __name__ == "__main__":
    unittest.main()
