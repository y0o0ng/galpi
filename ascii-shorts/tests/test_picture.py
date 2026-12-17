import json
import os
import pathlib
import sys
import tempfile
import unittest
from unittest import mock

import numpy as np
from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import picture as P  # noqa: E402
import materials  # noqa: E402
import source  # noqa: E402


def boom(*a, **k):
    raise AssertionError("the network must not be called")


class Spec(unittest.TestCase):
    def test_defaults_and_validation(self):
        s = P.parse_spec({"picture": {"prompt": "a pond"}, "water": ["sea"]}, "stem")
        self.assertEqual(s["name"], "stem")
        self.assertEqual(s["size"], (1080, 1440))
        self.assertIsNone(s["crop_top"])
        self.assertEqual(s["picture"]["light"], "")
        with self.assertRaises(ValueError):
            P.parse_spec({"picture": {"prompt": "x", "file": "y"}, "water": ["sea"]})
        with self.assertRaises(ValueError):
            P.parse_spec({"picture": {"file": "y"}, "water": ["lava"]})
        with self.assertRaises(ValueError):
            P.parse_spec({"picture": {"file": "y"}})
        with self.assertRaises(ValueError):
            P.parse_spec({"picture": {"file": "y"}, "water": ["sea"], "camera": {"fov": 40}})

    def test_prompt_has_camera_style_and_light(self):
        s = P.parse_spec({"picture": {"prompt": "a pond", "light": "sun", "palette": "teal"}, "water": ["sea"],
                          "camera": {"pitch": 55}})
        p = P.picture_prompt(s)
        for part in ("a pond", "55 degrees below the horizon", source.STYLE, source.TREAT, "Lighting: sun", "Palette: teal"):
            self.assertIn(part, p)
        s2 = P.parse_spec({"picture": {"prompt": "a pond"}, "water": ["sea"]})
        self.assertNotIn("below the horizon", P.picture_prompt(s2))


class Snap(unittest.TestCase):
    def test_snaps_noisy_blocks_to_ids(self):
        a = np.zeros((40, 40, 3), np.uint8)
        a[:, :20] = (0, 255, 255)                       # sea
        a[:, 20:] = (0, 255, 0)                         # foliage
        rng = np.random.default_rng(0)
        a = np.clip(a.astype(int) + rng.integers(-40, 40, a.shape), 0, 255).astype(np.uint8)
        ids, prev = P.snap_material(Image.fromarray(a), (40, 40))
        sea, fol = materials.STYLES.index("sea"), materials.STYLES.index("foliage")
        self.assertTrue((ids[5:35, :15] == sea).all())
        self.assertTrue((ids[5:35, 25:] == fol).all())
        self.assertEqual(ids.dtype, np.uint8)
        self.assertEqual(tuple(prev[5, 5]), (0, 255, 255))

    def test_mask_cleaning_removes_specks(self):
        ids = np.full((60, 60), materials.STYLES.index("sea"), np.uint8)
        ids[30, 30] = materials.STYLES.index("foliage")
        ids[10:40, 10:40] = materials.STYLES.index("foliage")
        m = P.material_mask(ids, ["foliage"])
        self.assertTrue(m[25, 25])
        self.assertFalse(m[3, 3])

    def test_frame_crop(self):
        im = Image.new("RGB", (100, 150))
        self.assertEqual(P.frame_crop(im, (50, 60), 10).size, (50, 60))
        self.assertEqual(P.frame_crop(im, (50, 60), 9999).size, (50, 60))     # clamped


class Choice(unittest.TestCase):
    A = dict(s0=1, s1=0, q0=.5, q1=0)
    M = dict(s0=1, s1=0, q0=.6, q1=0)

    def test_order(self):
        self.assertEqual(P.choose_perspective(self.A, self.M)[0], "angle")
        self.assertEqual(P.choose_perspective(None, self.M)[0], "measured")
        n, c = P.choose_perspective(None, None)
        self.assertEqual((n, c["q0"], c["q1"]), ("flat", 1.0, 0.0))

    def test_disagreement(self):
        self.assertAlmostEqual(P.q_disagreement(self.A, self.M, 1440), abs(0.5 / 0.6 - 1))
        self.assertLess(P.q_disagreement(self.A, self.A, 1440), 1e-12)


def make_spec(d, **kw):
    pic = pathlib.Path(d) / "pic.png"
    Image.fromarray((np.random.default_rng(1).random((96, 64, 3)) * 80 + 100).astype(np.uint8)).save(pic)
    s = {"name": "t", "size": [64, 96], "picture": {"file": str(pic)}, "water": ["sea"]}
    s.update(kw)
    return P.parse_spec(s)


class Skip(unittest.TestCase):
    def test_existing_outputs_skip_every_call_and_force_calls(self):
        with tempfile.TemporaryDirectory() as d:
            work = pathlib.Path(d) / "w"
            work.mkdir()
            spec = make_spec(d)
            Image.new("RGB", (64, 96), (200, 200, 200)).save(work / "picture.png")
            mat = np.zeros((96, 64, 3), np.uint8)
            mat[:] = (0, 255, 255)
            Image.fromarray(mat).save(work / "material.png")
            Image.new("RGB", (64, 96), (60, 140, 150)).save(work / "unlit.png")
            with mock.patch.object(source, "generate", boom), mock.patch.object(source, "edit", boom):
                rec = P.run(spec, work)                      # nothing to call: pictures exist
            self.assertTrue((work / "light.npz").exists())
            self.assertTrue((work / "perspective.json").exists())
            self.assertEqual(json.loads((work / "perspective.json").read_text())["chosen"], "flat")
            self.assertIn("ai_generated", rec)
            self.assertFalse(rec["ai_generated"])
            # --force with a given file copies instead of calling too (files are given only for the picture here)
            with mock.patch.object(source, "generate", boom), mock.patch.object(source, "edit", boom):
                with self.assertRaises(AssertionError):      # material/unlit are not given: forced, so the edit is called
                    P.run(spec, work, force=True)

    def test_missing_material_calls_edit_and_dry_calls_nothing(self):
        with tempfile.TemporaryDirectory() as d:
            work = pathlib.Path(d) / "w"
            spec = make_spec(d)
            with mock.patch.object(source, "generate", boom), mock.patch.object(source, "edit", boom):
                self.assertIsNone(P.run(spec, work, dry=True))
                self.assertFalse(work.exists())              # dry writes nothing
            calls = []

            def fake_edit(model, prompt, im, out, size):
                calls.append((model, out.name))
                Image.new("RGB", im.size, (0, 255, 255) if out.name == "material.png" else (60, 140, 150)).save(out)
            work.mkdir()
            with mock.patch.object(source, "generate", boom), mock.patch.object(source, "edit", fake_edit):
                rec = P.run(spec, work)
            self.assertEqual([c[1] for c in calls], ["material.png", "unlit.png"])
            self.assertEqual(calls[0][0], source.BG_MODEL)
            self.assertEqual(calls[1][0], source.HERO_MODEL)
            self.assertTrue(rec["ai_generated"])

    def test_generate_when_prompt(self):
        with tempfile.TemporaryDirectory() as d:
            work = pathlib.Path(d) / "w"
            work.mkdir()
            spec = P.parse_spec({"name": "g", "size": [64, 96], "picture": {"prompt": "a pond"}, "water": ["sea"]})
            seen = []

            def fake_gen(model, prompt, size, transparent, out):
                seen.append((model, size, transparent))
                Image.new("RGB", (64, 96), (10, 120, 120)).save(out)

            def fake_edit(model, prompt, im, out, size):
                Image.new("RGB", im.size, (0, 255, 255) if out.name == "material.png" else (60, 140, 150)).save(out)
            with mock.patch.object(source, "generate", fake_gen), mock.patch.object(source, "edit", fake_edit):
                P.run(spec, work)
            self.assertEqual(seen, [(source.BG_MODEL, "1024x1536", False)])


if __name__ == "__main__":
    unittest.main()
