"""Edge cases that used to divide by zero or give NaN: a near-black picture, a flat depth map,
a code scene with no solid layer.  Run: .venv/bin/python -m unittest discover -s tests"""
import json, pathlib, sys, tempfile, types, unittest, warnings
import numpy as np
from PIL import Image

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
import analyze
from analyze import PW, PH


def flat_depth_model():
    """A stand-in for onnxruntime whose depth model answers a constant: a flat depth map."""
    class Session:
        def __init__(self, *a, **k): pass

        def run(self, _, feeds):
            _, _, h, w = feeds["pixel_values"].shape
            return [np.full((1, h, w), 3.0, np.float32)]
    return types.SimpleNamespace(InferenceSession=Session)


class EdgeCases(unittest.TestCase):
    def setUp(self):
        warnings.simplefilter("error")          # a divide by zero or a NaN mean fails the test
        self.addCleanup(warnings.resetwarnings)
        sys.modules["onnxruntime"] = flat_depth_model()
        self.addCleanup(sys.modules.pop, "onnxruntime")

    def test_black_reference_gives_a_positive_edge_threshold(self):
        from ascii import Ascii
        from scene import load_preset
        R = Ascii(load_preset("default"), np.zeros((PH, PW, 3), np.float32))
        for cut in R.edge_cut.values():
            self.assertTrue(np.isfinite(cut) and cut > 0, cut)

    def test_flat_depth_map_normalizes(self):
        d = analyze.depth_map(Image.new("RGB", (PW, PH), (90, 90, 90)))
        self.assertTrue(np.isfinite(d).all())

    def test_black_background_analyzes(self):
        out = analyze.analyze_background(Image.new("RGB", (PW, PH)))
        for k, v in out.items():
            if v.dtype.kind == "f":
                self.assertTrue(np.isfinite(v).all(), k)

    def test_scene_with_no_solid_layer_has_no_lights(self):
        import lightmap
        with tempfile.TemporaryDirectory() as t:
            work = pathlib.Path(t)
            Image.new("RGBA", (PW, PH), (20, 30, 60, 255)).save(work / "sky.png")
            Image.new("RGB", (PW, PH), (2, 3, 8)).save(work / "night.png")
            scene = types.SimpleNamespace(spec={"stack": ["sky"]}, cover=np.zeros((PH, PW), np.float32))
            self.assertEqual(lightmap.find(scene, work), [])


def clip_frame(rgb):
    """A frame as the clip path hands it to the renderer."""
    h, w, _ = rgb.shape
    z = np.zeros((h, w), np.float32)
    return dict(rgb=rgb, spark=z, layer=np.ones((h, w), np.int8), vis=np.ones((h, w), np.float32),
                decode=np.zeros((h, w), bool), rim=np.zeros((h, w, 3), np.float32),
                edge_dir=np.full((h, w), -1, np.int8))


class GlyphMemory(unittest.TestCase):
    def test_a_cell_that_goes_black_goes_empty(self):
        """Glyph memory holds a cell's glyph while its tone moves less than look.hold; a dim cell
        that goes black moves less than that, and its dot stayed on the black forever."""
        from ascii import Ascii
        from scene import load_preset
        P = load_preset("default")
        ref = np.zeros((PH, PW, 3), np.float32); ref[:, : PW // 2] = 1.0
        dim = np.zeros((PH, PW, 3), np.float32); dim[:, PW // 2:] = 0.045
        black = np.zeros((PH, PW, 3), np.float32)
        R = Ascii(P, ref)
        ids = lambda R, rgb: [part[1] for part in R.choose(R.measure(clip_frame(rgb), [1]))]
        empty = ids(Ascii(P, ref), black)
        first = ids(R, dim)
        self.assertFalse(all(np.array_equal(a, b) for a, b in zip(first, empty)), "the dim cells must ink something")
        for a, b in zip(ids(R, black), empty):
            np.testing.assert_array_equal(a, b)



class Normals(unittest.TestCase):
    def test_a_bright_surface_draws_the_ramp_of_its_direction(self):
        """A bright smooth surface leaning up (normal tilted toward screen top) runs left-right:
        its cells draw from the horizontal direction ramp, and the same frame with no normal
        plane is the plain render."""
        from ascii import Ascii
        from raster import DIRS, GLYPHS, ramp
        from scene import load_preset
        P = load_preset("default")
        P["look"]["normals"] = {"facing": 0.35, "direction": 0.6}
        rgb = np.full((PH, PW, 3), 0.9, np.float32)
        n = np.zeros((PH, PW, 3), np.float32); n[..., 1], n[..., 2] = 0.6, 0.8
        R = Ascii(P, rgb)
        f = clip_frame(rgb); f["normal"] = n
        idx = R.choose(R.measure(f, [1]))[0][1]
        layer = P["layers"][1]
        horizontal = set(ramp(layer["cell"], layer["font"], DIRS[0])[0].tolist())
        inner = idx[2:-2, 2:-2]
        self.assertTrue(np.isin(inner, list(horizontal)).mean() > 0.95, "".join(sorted({GLYPHS[i] for i in inner.ravel()})))
        self.assertGreater(len(np.unique(inner)), 2, "neighbours should not all share one glyph")
        plain = Ascii(load_preset("default"), rgb)
        without = Ascii(P, rgb)
        for x, y in zip(plain.choose(plain.measure(clip_frame(rgb), [1])), without.choose(without.measure(clip_frame(rgb), [1]))):
            np.testing.assert_array_equal(x[1], y[1]); np.testing.assert_array_equal(x[2], y[2])

    def test_an_empty_pass_pixel_has_no_normal(self):
        """The pass stores 0 where there is no surface; that must stay zero, not decode to (-1, -1, -1)."""
        from clip import view_normal
        png = np.zeros((2, 2, 3), np.uint8); png[0, 0] = (128, 128, 255)
        n = view_normal(png, np.eye(3, dtype=np.float32))
        np.testing.assert_array_equal(n[1, 1], 0); np.testing.assert_array_equal(n[0, 1], 0)
        self.assertGreater(n[0, 0, 2], 0.5)


class Objects(unittest.TestCase):
    def test_a_cell_takes_the_material_covering_most_of_it(self):
        """Its center pixel can belong to a sliver of another material; most of the cell decides."""
        from ascii import majority, center
        st = np.zeros((12, 8), np.int8); st[:, :3] = 4          # leaf on 3 of 8 columns, center is not leaf
        st2 = np.zeros((12, 8), np.int8); st2[:, 3:] = 4        # leaf on 5 of 8 columns, center is leaf
        self.assertEqual(majority(st, (8, 12))[0, 0], 0); self.assertEqual(center(st, (8, 12))[0, 0], 0)
        self.assertEqual(majority(st2, (8, 12))[0, 0], 4)

    def test_a_material_with_its_own_glyphs_keeps_them_on_a_bright_surface(self):
        """Direction glyphs are for surfaces without glyphs of their own: a bright leaf with a
        normal plane still draws from its material's glyphs."""
        from ascii import Ascii
        from materials import STYLES
        from raster import ramp
        from scene import load_preset
        P = load_preset("default")
        glyphs = P["look"]["styles"]["foliage"]["glyphs"]
        P["look"].update(normals={"facing": 0.35, "direction": 0.6}, objects={"4": "foliage"},
                         styles={"foliage": {"glyphs": glyphs}})
        rgb = np.full((PH, PW, 3), 0.9, np.float32)
        n = np.zeros((PH, PW, 3), np.float32); n[..., 1], n[..., 2] = 0.6, 0.8
        f = clip_frame(rgb); f["normal"] = n; f["style"] = np.full((PH, PW), STYLES.index("foliage"), np.int8)
        R = Ascii(P, rgb)
        idx = R.choose(R.measure(f, [1]))[0][1]
        layer = P["layers"][1]
        own = set(ramp(layer["cell"], layer["font"], glyphs)[0].tolist())
        self.assertTrue(np.isin(idx[2:-2, 2:-2], list(own)).all())


if __name__ == "__main__":
    unittest.main()
