"""plan-street panel and sound: the scene file's panel finds its lines and keeps a line lit; the new kinds are in KINDS, the old ones are
untouched, the candidates differ, the footsteps follow the walkers, the mix reaches its loudness. Run: .venv/bin/python -m unittest discover -s tests"""
import hashlib, json, os, pathlib, sys, tempfile, unittest
import numpy as np

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "svg"))
import sound
from sound import SR
import plan_street as ps
from encode import SceneCodePanel

# sha256 (first 16 hex) of json.dumps(kind, sort_keys=True) of every kind that existed before plan-street: they must not change
OLD_KINDS = {"crossing_bell": "754f59b60c03cab2", "tram_bell": "aaf5de91476aff69", "door_open": "0cc164bbf15dcfaf",
             "door_close": "fe2dfe46272aef08", "waves": "a61a29cb44036b8b", "wind": "1f0a88ca441f02b4", "pond_water": "64dd235e4cac6e1c",
             "plop_in": "4507ae9f69362934", "plop_out": "1f4de82893d49a16", "wheels": "505a22b5ec0e41bf"}
TL = ps.timeline_json()
SCENE = json.loads((ROOT / "scenes" / "plan-street.json").read_text())


def centroid(x):
    s = np.abs(np.fft.rfft(x))
    return float((s * np.fft.rfftfreq(len(x), 1 / SR)).sum() / s.sum())


class Kinds(unittest.TestCase):
    def test_old_kinds_are_unchanged(self):
        for k, h in OLD_KINDS.items():
            self.assertEqual(hashlib.sha256(json.dumps(sound.KINDS[k], sort_keys=True).encode()).hexdigest()[:16], h, k)

    def test_candidates_differ_clearly_and_sit_at_their_level(self):
        for name, ratio in (("step_soft", 2.0), ("lamp_on", 1.5)):
            xs = [sound.hit(sound.KINDS[f"{name}_{c}"]) for c in "abc"]
            cs = sorted(centroid(x) for x in xs)
            self.assertGreater(cs[-1] / cs[0], ratio, name)                        # darkest and brightest candidate far apart
            for c, x in zip("abc", xs):
                self.assertAlmostEqual(sound.active_rms_db(x), sound.KINDS[f"{name}_{c}"]["db"], delta=0.3)
                tail = x[int(1.2 * SR):]                                          # candidates start 1.2 s apart: nothing may ring into the next
                if len(tail):
                    self.assertLess(20 * np.log10(np.sqrt(np.mean(tail ** 2)) / np.abs(x).max() + 1e-12), -40)

    def test_wind_candidates_follow_the_gust(self):
        frames = 96
        t = np.arange(frames) / 24
        wind = 0.25 + 0.75 * np.where((t > 0.8) & (t < 3.2), np.sin(np.pi * (t - 0.8) / 2.4) ** 2, 0.0)
        for c in "abc":
            x = sound.follow(sound.KINDS[f"lane_wind_{c}"], {"fps": 24, "frames": frames, "wind": list(wind)})
            env = np.sqrt((x[: len(x) // 4 * 4].reshape(-1, SR // 4) ** 2).mean(1))      # quarter seconds
            self.assertGreater(env[8:12].mean(), 2.5 * env[:2].mean(), c)          # the gust (2 s) is much louder than the calm (0 s)


class Timeline(unittest.TestCase):
    def test_a_step_event_per_toe_off(self):
        for n, w in ps.tl.walkers.items():
            steps = [e for e in TL["events"] if e["name"].startswith(n + "_step_")]
            self.assertEqual(len(steps), len(w.kicks()), n)
            st = sorted(e["start"] for e in steps)
            gaps = np.diff(st)
            walking = gaps[gaps <= 14]
            self.assertTrue((walking >= 8).all(), (n, gaps.tolist()))                  # a step every 0.42 s (student) to 0.5 s (office)
            long = gaps[gaps > 14]
            self.assertEqual(len(long), 1 if w.stop_x is not None else 0)              # the only pause is the stop
            if w.stop_x is not None:
                self.assertTrue((long >= w.hold * TL["fps"]).all())

    def test_wind_is_a_closed_loop_between_calm_and_gust(self):
        w = np.array(TL["wind"])
        self.assertEqual(len(w), TL["frames"])
        self.assertGreaterEqual(w.min(), 0.25 - 1e-9)
        self.assertLessEqual(w.max(), 1.0 + 1e-9)
        self.assertLess(abs(w[0] - w[-1]), 0.1)                                     # frame 575 -> 0: the same gust, no jump
        self.assertLess(np.abs(np.diff(w)).max(), 0.08)


class Panel(unittest.TestCase):
    def setUp(self):
        self.cfg = dict(SCENE["panel"])
        self.tmp = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False)
        json.dump(TL, self.tmp)
        self.tmp.close()
        self.cfg["timeline"] = self.tmp.name

    def tearDown(self):
        os.unlink(self.tmp.name)

    def test_every_live_line_is_found_and_the_block_fits(self):
        p = SceneCodePanel(1080, 1440 - 960, self.cfg, TL["frames"])
        self.assertEqual(len(p.rows), 20)                                           # the whole timeline block stands still
        self.assertEqual(len(p.live), len(self.cfg["live"]))
        a = p.render(0)
        self.assertEqual(a.shape, (480, 1080, 3))

    def test_no_stretch_over_five_seconds_without_a_lit_line(self):
        p = SceneCodePanel(1080, 480, self.cfg, TL["frames"])
        lit = np.zeros(TL["frames"], bool)
        for row, tag, s, e in p.live:
            lit[s:e] = True
        run = longest = 0
        for v in np.concatenate([lit, lit]):                                        # round the loop
            run = 0 if v else run + 1
            longest = max(longest, run)
        self.assertLess(longest / TL["fps"], 5.0)

    def test_the_live_line_is_lit_while_its_event_runs(self):
        p = SceneCodePanel(1080, 480, self.cfg, TL["frames"])
        by = {tag: (s, e) for row, tag, s, e in p.live}
        s, e = by["stops under the tree"]
        mid = (s + e) // 2
        self.assertTrue(any(a > 0.99 for r, a in p.alpha(mid)))
        self.assertFalse(any(a > 0.01 for r, a in p.alpha(0)))
        self.assertGreater(np.abs(p.render(mid).astype(int) - p.render(0).astype(int)).sum(), 0)

    def test_scene_file_names_only_real_events_and_kinds(self):
        names = {e["name"] for e in TL["events"]}
        for en, specs in SCENE["sound"]["events"].items():
            self.assertIn(en, names)
            for sp in specs if isinstance(specs, list) else [specs]:
                self.assertIn(sp["kind"], sound.KINDS)
        for en in SCENE["panel"]["live"]:
            self.assertIn(en, names)


class Mix(unittest.TestCase):
    def test_a_footstep_lands_on_its_frame(self):
        ev = next(e for e in TL["events"] if e["name"] == "office_step_3")
        scene = {"sound": {"events": {"office_step_3": {"kind": "step_soft_a", "when": "start"}}, "ceiling_db": 0}}
        x, rep = sound.mix(scene, TL)
        onset = int(np.argmax(np.abs(x) > 0.1 * np.abs(x).max()))
        self.assertAlmostEqual(onset / SR, ev["start"] / TL["fps"], delta=0.02)
        self.assertEqual(rep[0]["at"], [ev["start"]])

    def test_the_whole_mix_reaches_its_loudness_and_never_clips(self):
        x, rep = sound.mix(SCENE, TL)
        self.assertEqual(len(x), TL["frames"] // TL["fps"] * SR)
        self.assertLessEqual(np.abs(x).max(), 10 ** (SCENE["sound"]["ceiling_db"] / 20) + 1e-9)
        with tempfile.TemporaryDirectory() as d:
            sound.write_wav(pathlib.Path(d) / "m.wav", x)
            self.assertAlmostEqual(sound.loudness(pathlib.Path(d) / "m.wav")["lufs"], SCENE["sound"]["lufs"], delta=0.3)
        # events stay in front of the wind: the quietest hit is not buried (hits are measured on their own active part)
        wind = next(r for r in rep if r["form"] == "follow")
        hits = [r["rms_db"] for r in rep if r["form"] == "hit"]
        self.assertGreater(min(hits), wind["rms_db"] + 8)

    def test_a_scene_without_lufs_is_not_touched(self):
        scene = {"sound": {"events": {"office_step_3": {"kind": "step_soft_a", "when": "start"}}, "ceiling_db": 0}}
        x1, _ = sound.mix(scene, TL)
        x2, _ = sound.mix({"sound": {**scene["sound"]}}, TL)
        self.assertTrue(np.array_equal(x1, x2))
        self.assertAlmostEqual(sound.active_rms_db(x1), sound.KINDS["step_soft_a"]["db"], delta=0.5)


if __name__ == "__main__":
    unittest.main()
