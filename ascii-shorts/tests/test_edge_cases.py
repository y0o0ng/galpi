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


if __name__ == "__main__":
    unittest.main()
