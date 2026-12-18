"""sound.py: seamless beds, a scheduled sound lands at its frame, wrapping at the loop end, the mix never clips, every kind renders at its level.
Run: .venv/bin/python -m unittest discover -s tests"""
import json, pathlib, sys, unittest
import numpy as np

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import sound
from sound import SR

FPS, FRAMES = 24, 576
CLICK = {"form": "hit", "db": -20, "anchor": 0.2,                       # a plain test kind: a tone that starts at 0.2 s into the sound
         "layers": [{"wave": "tri", "f": 400, "at": 0.2, "len": 0.5, "a": 0.001, "tau": 0.1, "fc": 3000}]}


def tl(events=(), speed=None):
    return {"fps": FPS, "frames": FRAMES, "events": list(events), "tram_speed": speed or [0.0] * FRAMES}


def onset(x, frac=0.1):
    return int(np.argmax(np.abs(x) > frac * np.abs(x).max()))


class Sound(unittest.TestCase):
    def test_beds_are_seamless(self):
        for name in ("waves", "wind"):
            x = sound.bed(sound.KINDS[name], FRAMES, FPS)
            self.assertEqual(len(x), FRAMES // FPS * SR)
            d = np.abs(np.diff(x))
            join = abs(x[0] - x[-1])                                    # the step from the last sample to the first, as any other step
            self.assertLessEqual(join, np.percentile(d, 99.9) * 1.5, name)
            slow = sound.lowpass(x, 40)                                 # and the slow part joins without a jump too
            self.assertLessEqual(abs(slow[0] - slow[-1]), np.percentile(np.abs(np.diff(slow)), 99.9) * 1.5, name)

    def test_follow_is_seamless_and_follows_the_control(self):
        speed = [0.0] * FRAMES
        speed[100:200] = [1.0] * 100
        t = tl(speed=speed)
        x = sound.follow(sound.KINDS["wheels"], t)
        env = np.abs(x).reshape(-1, SR // 4).mean(1)                   # quarter-second means
        self.assertGreater(env[int(3 * 4 + 6):int(3 * 4 + 14)].mean(), 20 * env[:8].mean())
        self.assertLess(abs(x[0] - x[-1]), 5 * np.abs(np.diff(x)).max())

    def test_a_scheduled_sound_lands_at_its_frame(self):
        for frame in (100, 333):
            ev = {"name": "e", "start": frame, "end": frame + 9}
            scene = {"sound": {"events": {"e": {"kind": "click", "when": "start"}}}}
            x, rep = sound.mix(scene, tl([ev]), {"click": CLICK})
            self.assertAlmostEqual(onset(x) / SR, frame / FPS, delta=0.002)         # the anchor lines the tone's start up with the event
            self.assertEqual(rep[0]["at"], [frame])

    def test_a_repeating_event_lands_on_every_period(self):
        ev = {"name": "b", "start": 16, "end": 160, "period": 12}
        scene = {"sound": {"events": {"b": {"kind": "click", "when": "repeat"}}}}
        _, rep = sound.mix(scene, tl([ev]), {"click": CLICK})
        self.assertEqual(rep[0]["at"], list(range(16, 160, 12)))

    def test_what_rings_past_the_loop_end_wraps_to_the_start(self):
        ev = {"name": "e", "start": FRAMES - 3, "end": FRAMES}
        scene = {"sound": {"events": {"e": {"kind": "click", "when": "start"}}, "ceiling_db": 0}}
        wrapped, _ = sound.mix(scene, tl([ev]), {"click": CLICK})
        self.assertGreater(np.abs(wrapped[:SR // 4]).max(), 0.01)                  # the ring is at the start of the loop
        self.assertEqual(len(wrapped), FRAMES // FPS * SR)
        ev["start"] = 100
        free, _ = sound.mix(scene, tl([ev]), {"click": CLICK})
        self.assertAlmostEqual((wrapped ** 2).sum(), (free ** 2).sum(), delta=1e-6 * (free ** 2).sum())   # nothing lost by the wrap

    def test_the_mix_never_clips(self):
        evs = [{"name": f"e{i}", "start": 10 + i, "end": 20 + i} for i in range(40)]      # forty loud sounds on top of each other
        loud = dict(CLICK, db=-3)
        scene = {"sound": {"events": {e["name"]: {"kind": "click", "when": "start"} for e in evs}, "ceiling_db": -1}}
        x, _ = sound.mix(scene, tl(evs), {"click": loud})
        self.assertLessEqual(np.abs(x).max(), 10 ** (-1 / 20) + 1e-9)
        self.assertTrue(np.isfinite(x).all())

    def test_every_kind_renders_at_its_level(self):
        t = json.loads((ROOT / "work/tram-stop/timeline.json").read_text()) if (ROOT / "work/tram-stop/timeline.json").exists() else tl(speed=[1.0] * FRAMES)
        t = {**t, "wind": t.get("wind", [1.0] * t["frames"])}                     # the control of plan-street's wind (a follow kind)
        for name, k in sound.KINDS.items():
            x = {"hit": lambda: sound.hit(k), "bed": lambda: sound.bed(k, FRAMES, FPS), "follow": lambda: sound.follow(k, t)}[k["form"]]()
            self.assertTrue(np.isfinite(x).all(), name)
            self.assertLess(np.abs(x).max(), 1.0, name)
            # a hierarchy, not one level: event sounds in front (-30..-20 dB), what runs on underneath (beds, follow) below -30
            if k["form"] == "hit":
                self.assertTrue(-30 <= k["db"] <= -20, name)
            else:
                self.assertTrue(-50 <= k["db"] <= -30, name)

    def test_the_tram_stop_mix(self):
        p = ROOT / "work/tram-stop/timeline.json"
        if not p.exists():
            self.skipTest("no timeline (blender -b -P blender/tram_stop.py -- --timeline work/tram-stop/timeline.json)")
        x, rep = sound.mix(json.loads((ROOT / "scenes/tram-stop.json").read_text()), json.loads(p.read_text()))
        self.assertLessEqual(np.abs(x).max(), 10 ** (-1 / 20))
        self.assertEqual(len(x), FRAMES // FPS * SR)
        self.assertEqual({r["kind"] for r in rep}, {"waves", "wind", "crossing_bell", "tram_bell", "wheels", "door_open", "door_close"})


if __name__ == "__main__":
    unittest.main()
