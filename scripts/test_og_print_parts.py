"""Loose parts stay on the model (kit 1.9.49): python -m unittest scripts/test_og_print_parts.py
Runs only where the mesh tools are installed, like the other real-shape tests."""
import importlib.util, os, tempfile, unittest

spec = importlib.util.spec_from_file_location("og_print_parts", os.path.join(os.path.dirname(__file__), "og_print.py"))
o = importlib.util.module_from_spec(spec); spec.loader.exec_module(o)
try:
    import manifold3d, numpy as np, pymeshfix, scipy, trimesh  # noqa: F401,E401
    HAVE = True
except ImportError:
    HAVE = False


def car(gap):
    """A box car, 140 long, with four wheels `gap` away from its sides (Z up)."""
    parts = [trimesh.creation.box((140, 50, 30), trimesh.transformations.translation_matrix((0, 0, 25)))]
    for x in (-45, 45):
        for y in (-1, 1):
            t = trimesh.transformations.translation_matrix((x, y * (25 + gap + 4), 12))
            parts.append(trimesh.creation.cylinder(12, 8, transform=t @ trimesh.transformations.rotation_matrix(np.pi / 2, (1, 0, 0))))
    return trimesh.util.concatenate(parts)


@unittest.skipUnless(HAVE, "needs the mesh tools")
class PartsTests(unittest.TestCase):
    def make(self, mesh):
        d = tempfile.mkdtemp()
        mesh.export(os.path.join(d, "in.stl"))
        rep = o.prepare(os.path.join(d, "in.stl"), os.path.join(d, "out"), float(mesh.extents[2]), "h3c", up="z")
        return rep, trimesh.load(os.path.join(d, "out", "model.stl"))

    def test_wheels_just_off_the_car_are_joined(self):
        rep, m = self.make(car(0.65))
        self.assertTrue(rep["ok"], rep)
        self.assertEqual(rep["joined"], 4)
        self.assertEqual(m.body_count, 1)
        self.assertAlmostEqual(m.extents[1], 50 + 2 * 8.65, delta=0.2)  # nothing lost, nothing moved

    def test_things_standing_well_apart_stay_apart_and_are_reported(self):
        rep, m = self.make(car(12))
        self.assertEqual((rep["ok"], rep.get("joined"), rep["loose_parts"], m.body_count), (True, None, 4, 5))

    def test_mending_never_drops_a_piece(self):
        m = car(0.65)
        keep = np.ones(len(m.faces), dtype=bool)
        keep[0] = False                                       # a hole in the body
        m.update_faces(keep)
        v, f = o.meshfix(m.vertices, m.faces)
        self.assertEqual(trimesh.Trimesh(v, f).body_count, 5)
        rep, out = self.make(m)
        self.assertEqual((rep["ok"], out.body_count), (True, 1))


if __name__ == "__main__":
    unittest.main()
