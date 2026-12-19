"""Tests of the parts of the plan-street scene: timeline, the stop of the walker, wind and petals, sway, the light split."""
import math
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "svg"))
import numpy as np  # noqa: E402
import walker  # noqa: E402
import petals  # noqa: E402
import street_light as sl  # noqa: E402
from street_timeline import Timeline  # noqa: E402
from sway import Sway  # noqa: E402
from street_lane import LANE  # noqa: E402

PX = 183.0


def make_tl():
    tl = Timeline(24, 24)
    tl.gust(0.0, 0.8)
    tl.gust(5.0, 0.6)
    tl.gust(16.5, 0.7)
    s = tl.walker("student")
    s.cross(at=1.2)
    o = tl.walker("office")
    o.cross(at=12.23).stop(x=590, hold=1.8).look_up(14.9, 15.9)
    tl.daylight.fade("night", 6.5, 10.5).fade("day", 18.5, 23.0)
    tl.lamp.on(8.5).off(20.5)
    tl.windows.on(8.8).off(20.8)
    tl.vending.on(9.0).dim(21.5)
    return tl


class TimelineTest(unittest.TestCase):
    def test_day_curve_is_closed_and_smooth(self):
        tl = make_tl()
        self.assertAlmostEqual(tl.L(0.0), tl.L(24.0), 9)
        self.assertEqual(tl.L(0.0), 1.0)
        self.assertEqual(tl.L(12.0), 0.0)
        step = max(abs(tl.L((i + 1) / 24) - tl.L(i / 24)) for i in range(576))
        self.assertLess(step, 0.1)
        self.assertLess(abs(tl.L(23.99) - tl.L(0.0)), 1e-6)         # the seam
        vals = [tl.L(i / 24) for i in range(576)]
        self.assertTrue(all(0.0 <= v <= 1.0 for v in vals))

    def test_lights_follow_their_times(self):
        tl = make_tl()
        self.assertEqual(tl.switch_value("lamp", 8.0), 0.0)
        self.assertGreater(tl.switch_value("lamp", 10.0), 0.99)
        self.assertEqual(tl.switch_value("lamp", 22.0), 0.0)
        self.assertEqual(tl.switch_value("lamp", 0.0), tl.switch_value("lamp", 24.0))
        self.assertGreater(tl.switch_value("vending", 12.0), 0.99)
        self.assertEqual(tl.switch_value("windows", 23.0), 0.0)

    def test_walker_goes_one_way_and_stops_where_asked(self):
        tl = make_tl()
        o = tl.walkers["office"]
        xs = [o.state(i / 24)["x"] for i in range(int(12.3 * 24), int(20 * 24))]
        self.assertTrue(all(b <= a + 1e-9 for a, b in zip(xs, xs[1:])))              # never backwards
        self.assertAlmostEqual(o.state((o.tS + o.tD) / 2)["x"], 590.0, 6)
        self.assertLess(o.tD - o.tS, 1.9)
        a, b = o.state(o.tS + 0.5)["c"], o.state(o.tS + 1.0)["c"]
        self.assertEqual(a, b)                                                       # standing: the cycle does not advance
        self.assertEqual(o.state(o.tS + 0.5)["settle"], 1.0)
        self.assertEqual(o.state(o.tE + 0.5)["settle"], 0.0)
        # speed ramps without jumps: the largest change of step length between frames is small
        d = [o.state((i + 1) / 24)["x"] - o.state(i / 24)["x"] for i in range(int(13 * 24), int(19 * 24))]
        self.assertLess(max(abs(b - a) for a, b in zip(d, d[1:])), 3.0)
        self.assertAlmostEqual(min(d), -PX * walker.STRIDE / 24, 1)                  # the full pace is 9.15 px/frame

    def test_nobody_crosses_the_seam(self):
        tl = make_tl()
        for w in tl.walkers.values():
            a, b = w.span()
            self.assertGreater(a, 0.5)
            self.assertLess(b, 23.0)
            self.assertFalse(w.state(0.0)["visible"])

    def test_kicks_are_toe_offs_every_half_cycle(self):
        tl = make_tl()
        k = tl.walkers["student"].kicks()
        self.assertGreater(len(k), 8)
        gaps = [b[0] - a[0] for a, b in zip(k, k[1:])]
        self.assertLess(max(gaps) - min(gaps), 0.05)
        self.assertAlmostEqual(gaps[0], 0.5, 1)
        for t, c, foot in tl.walkers["office"].kicks():
            self.assertTrue(abs(((c - 0.1) / 0.5) - round((c - 0.1) / 0.5)) < 1e-9)

    def test_events_fit_in_the_loop(self):
        ev = make_tl().events()
        self.assertEqual(ev["frames"], 576)
        for e in ev["events"]:
            self.assertTrue(0 <= e["start"] < e["end"] <= 576, e)


class LaneTest(unittest.TestCase):
    """The walkers go along the lane in the picture's perspective (the old path was a flat row across the frame)."""
    def lane_tl(self):
        tl = Timeline(24, 24)
        tl.walker("student", lane=LANE).cross(at=1.2, start_x=905, end_x=-60, speed=1.0)
        tl.walker("office", lane=LANE).cross(at=11.9, start_x=905, end_x=-60).stop(x=590, hold=1.8)
        return tl

    def test_the_path_runs_into_the_vanishing_point_and_size_follows(self):
        self.assertAlmostEqual(LANE.row(LANE.xv), LANE.yh, 6)
        self.assertAlmostEqual(LANE.scale(LANE.xv), 0.0, 6)
        a, b = 800.0, 200.0
        self.assertAlmostEqual(LANE.scale(a) / LANE.scale(b), (LANE.xv - a) / (LANE.xv - b), 9)       # px per metre is proportional to the distance to the VP
        self.assertLess(LANE.scale(a), LANE.scale(b))                                                 # farther right = smaller
        self.assertLess(LANE.row(a), LANE.row(b))                                                     # and higher up the frame
        for x in (900.0, 500.0, 0.0):
            self.assertAlmostEqual(LANE.x(LANE.z(x)), x, 6)

    def test_path_runs_parallel_to_the_wall_in_the_pictures_perspective(self):
        wall = -0.0661                                                        # measured: rows per px of the wall's foot line, through (100, 1120)
        wall_row_at_vp = 1120 + wall * (LANE.xv - 100)
        self.assertLess(abs(wall_row_at_vp - LANE.yh), 15.0)                  # the wall's foot line and the path meet at the same vanishing point
        self.assertAlmostEqual(LANE.row(LANE.xv), LANE.yh, 6)
        self.assertLess((LANE.row(800) - LANE.row(200)) / (800 - 200), 0)    # the path rises to the right like the wall's foot line, and is nearer the camera:
        self.assertGreater(LANE.scale(300.0), 300.0)                          # steeper, and a person 1.55 m is over 450 px tall at x = 300 (the old line: 191 px/m)
        self.assertGreater(abs(math.degrees(math.atan(0.0)) - math.degrees(math.atan(wall))), 3.5)      # a flat row would be off by this

    def test_ground_speed_is_a_real_pace(self):
        tl = self.lane_tl()
        w = tl.walkers["student"]
        for t0 in (1.5, 3.0, 5.0):
            z0, z1 = (LANE.z(w.state(t)["x"]) for t in (t0, t0 + 0.5))
            self.assertAlmostEqual((z1 - z0) / 0.5, walker.STRIDE * w.speed, 3)

    def test_both_walk_one_way_and_stop_where_asked(self):
        tl = self.lane_tl()
        o = tl.walkers["office"]
        xs = [o.state(i / 24)["x"] for i in range(int(12.0 * 24), int(18.7 * 24))]
        self.assertTrue(all(b <= a + 1e-9 for a, b in zip(xs, xs[1:])))
        self.assertAlmostEqual(o.state((o.tS + o.tD) / 2)["x"], 590.0, 6)
        self.assertGreater(tl.walkers["student"].span()[1], 4.5)
        self.assertLess(tl.walkers["student"].span()[1], 7.0)
        self.assertLess(o.span()[1], 23.0)

    def test_planted_feet_stay_put_on_the_ground_in_perspective(self):
        tl = self.lane_tl()
        for name, (a, b) in (("student", (2.0, 5.5)), ("office", (12.0, 19.0))):
            w = tl.walkers[name]
            per = walker.PEOPLE[name]
            last, worst, n = {}, 0.0, 0
            for i in range(int(a * 96), int(b * 96)):
                t = i / 96
                s = w.state(t)
                if not s["visible"]:
                    continue
                p = walker.pose(per, s["c"], "walk", s["look"], walker.STRIDE, s["settle"])
                for side in ("near", "far"):
                    d = p[side]
                    for k in ("heel", "toe"):
                        pt = LANE.joint(s["x"], (d[k][0], 0.0))          # the ground point under the heel or toe
                        if d["planted"] and d[k][1] < 5e-4:
                            if (side, k) in last and t - last[(side, k)][2] < 1.5 / 96:
                                n += 1
                                worst = max(worst, abs(pt[0] - last[(side, k)][0]), abs(pt[1] - last[(side, k)][1]))
                            last[(side, k)] = (pt[0], pt[1], t)
            self.assertGreater(n, 200, name)
            self.assertLess(worst, 0.05, name)                             # px between quarter-frames: exactly fixed

    def test_drawn_person_has_the_size_of_the_perspective(self):
        w = walker.Walker("student", 183, lane=LANE)
        for x in (800, 300):
            L = w.layers(0.3, x, LANE.row(x))
            ys = np.nonzero(L["ids"] > 0)[0]
            h = ys.max() - ys.min()
            self.assertAlmostEqual(h / (1.55 * LANE.scale(x)), 1.0, delta=0.08)
            low = max(f[1] for f in L["feet"])
            self.assertAlmostEqual(low, LANE.row(x), delta=3.0)               # the feet are on the lane's ground row


class TurnTest(unittest.TestCase):
    def test_three_quarter_body_is_wider_than_a_profile(self):
        from street_lane import LANE
        wid = {}
        for turn in (0.0, 1.0):
            per = dict(walker.PEOPLE["office"], turn=turn)
            w = walker.Walker(per, 183.0, lane=LANE)
            L = w.layers(10.3, 590.0, float(LANE.row(590.0)), "walk", 0.0, settle=1.0)
            m = L["ids"] > 0
            h = m.shape[0]
            rows = m[int(h * 0.30):int(h * 0.45)]                      # the chest
            wid[turn] = rows.sum(1).mean()                             # mean width of a row (the swinging arm widens the span of the band)
        self.assertGreater(wid[1.0], wid[0.0] * 1.2)


class StopTest(unittest.TestCase):
    """The foot that stays does not slide while the other comes down; and the same when setting off again."""
    def test_planted_feet_stay_put_through_the_stop(self):
        tl = make_tl()
        o = tl.walkers["office"]
        per = walker.PEOPLE["office"]
        last, worst, n = {}, 0.0, 0
        for i in range(int(13.0 * 24 * 4), int(19.0 * 24 * 4)):
            t = i / 96
            s = o.state(t)
            p = walker.pose(per, s["c"], "walk", s["look"], walker.STRIDE, s["settle"])
            for side in ("near", "far"):
                d = p[side]
                for k in ("heel", "toe"):
                    wx, y = s["x"] - PX * d[k][0], d[k][1]                     # facing left on the screen
                    if d["planted"] and y < 5e-4:
                        if (side, k) in last and t - last[(side, k)][1] < 1.5 / 96:
                            n += 1
                            worst = max(worst, abs(wx - last[(side, k)][0]))
                        last[(side, k)] = (wx, t)
        self.assertGreater(n, 300)
        self.assertLess(worst, 0.2)             # px between quarter-frames (the numbers are exact; the tolerance is rounding)

    def test_legs_keep_their_length_and_a_foot_is_down(self):
        tl = make_tl()
        o = tl.walkers["office"]
        per = walker.PEOPLE["office"]
        H = per["height"]
        for i in range(int(13 * 24), int(19 * 24)):
            s = o.state(i / 24)
            p = walker.pose(per, s["c"], "walk", s["look"], walker.STRIDE, s["settle"])
            self.assertTrue(p["near"]["planted"] or p["far"]["planted"] or s["settle"] > 0, i)
            for side in ("near", "far"):
                self.assertAlmostEqual(math.dist(p["hip"], p[side]["knee"]), walker.THIGH * H, 6)
                self.assertGreaterEqual(min(p[side]["heel"][1], p[side]["toe"][1]), -1e-6)

    def test_settled_pose_is_a_stand(self):
        per = walker.PEOPLE["office"]
        p = walker.pose(per, 10.3, "walk", 0.0, walker.STRIDE, 1.0)
        self.assertTrue(p["near"]["planted"] and p["far"]["planted"])
        self.assertAlmostEqual(p["near"]["ankle"][1], p["far"]["ankle"][1], 9)
        # the stop's feet are STANCE x height apart in the pose; the three-quarter offsets (turn) bring them closer on the screen
        self.assertAlmostEqual(abs(p["near"]["ankle"][0] - p["far"]["ankle"][0]), walker.STANCE * per["height"], 9)
        self.assertAlmostEqual(p["lean"], 0.0, 9)


class WindPetalTest(unittest.TestCase):
    def test_wind_is_periodic_and_the_seam_is_open(self):
        w = petals.Wind([(0.0, 0.8), (5.0, 0.6), (16.5, 0.7)], 24.0)
        for a, b in ((20.0, 22.0), (23.0, 25.0), (-1.0, 1.0), (4.0, 9.0)):
            self.assertAlmostEqual(w.travel(a, b), w.travel(a + 24, b + 24), 6)
            self.assertAlmostEqual(w.travel(a, b), w.travel(a - 24, b - 24), 6)
        self.assertAlmostEqual(w.speed(0.3), w.speed(24.3), 9)
        self.assertGreater(w.speed(23.5), w.base + 50)             # the gust at 0 s is already blowing before the seam
        self.assertAlmostEqual(w.speed(23.99), w.speed(-0.01), 9)
        self.assertTrue(all(0 <= w.envelope(i / 24) <= 1 for i in range(576)))

    def test_travel_is_the_integral_of_the_speed(self):
        w = petals.Wind([(5.0, 0.6)], 24.0)
        ts = np.linspace(4.0, 8.0, 4001)
        num = np.trapezoid([w.speed(t) for t in ts], ts)
        self.assertAlmostEqual(num, w.travel(4.0, 8.0), 1)

    def _field(self):
        w = petals.Wind([(0.0, 0.8), (5.0, 0.6)], 24.0)
        sp = np.stack([np.linspace(50, 900, 200), np.linspace(450, 640, 200)], 1)
        return petals.PetalField(sp, w, n=60, seed=3)

    def test_every_lifetime_divides_the_loop(self):
        pf = self._field()
        for T in pf.T:
            self.assertAlmostEqual(24.0 / T, round(24.0 / T), 9)
            self.assertTrue(4.0 <= T <= 12.0)

    def test_petals_at_t_and_t_plus_loop_are_identical(self):
        pf = self._field()
        for t in (0.0, 3.3, 11.9, 23.99):
            a, b = pf.sprites(t), pf.sprites(t + 24.0)
            self.assertEqual(len(a), len(b))
            for p, q in zip(a, b):
                for k in ("x", "y", "alpha", "size"):
                    self.assertAlmostEqual(p[k], q[k], 6)
                self.assertAlmostEqual(math.sin(p["angle"]), math.sin(q["angle"]), 6)         # the angle is whole turns apart

    def test_petals_fall_and_fade(self):
        pf = self._field()
        sp = pf.sprites(7.0)
        self.assertGreater(len(sp), 10)
        for s in sp:
            self.assertTrue(0.0 < s["alpha"] <= 1.0)
            self.assertTrue(12.0 <= s["size"] <= 25.0)
        # a petal never starts or ends with a pop: alpha is 0 at its birth
        i = 5
        t0 = pf.phase[i]
        a0 = [s for s in pf.sprites(t0 + 1e-3)]
        self.assertTrue(all(s["alpha"] < 0.05 or s["kind"] for s in a0))

    def test_kick_petals_are_a_few_separate_petals(self):
        ev = [(5.0, 500.0, 1170.0, 1.0, 42)]
        k = petals.Kicks(ev)
        self.assertEqual(k.sprites(4.99), [])
        self.assertEqual(k.sprites(5.0 + 0.85), [])
        mx, mn, cnt, close = 0.0, 0.0, 0, 1e9
        for i in range(0, 20):
            sp = k.sprites(5.0 + i / 24)
            cnt = max(cnt, len(sp))
            for s in sp:
                mn = min(mn, s["y"] - 1170.0)
                mx = max(mx, abs(s["x"] - 500.0))
        self.assertTrue(4 <= cnt <= 5)
        self.assertGreater(-mn, 0.1 * PX)           # thrown up at least 10 cm
        self.assertLess(-mn, 0.32 * PX)             # 0.25 m of throw plus up to 0.09 m of where on the ground it started
        self.assertGreater(mx, 0.3 * PX)            # they scatter, not a clump: at least 30 cm back
        self.assertLess(mx, 0.65 * PX)
        # they land apart: landed (t = 0.75 s) no two petals' centres are closer than a petal is wide
        for seed in range(30):
            rest = petals.Kicks([(5.0, 500.0, 1170.0, 1.0, seed)]).sprites(5.0 + 0.75)
            for i, p in enumerate(rest):
                for q in rest[i + 1:]:
                    d = math.hypot(p["x"] - q["x"], p["y"] - q["y"])
                    self.assertGreater(d, 0.5 * petals.PETAL_PX * 0.85, seed)

    def test_landing_stays_on_the_shoulder_then_leaves(self):
        anchor = lambda t: (600.0 - 10 * max(0, t - 18), 900.0)
        ld = petals.Landing(15.2, 3, 17.4, anchor, seed=1)
        self.assertEqual(ld.sprites(12.0), [])
        a, b = ld.sprites(16.0), ld.sprites(17.0)
        self.assertEqual(len(a), 3)
        for p, q in zip(a, b):
            self.assertAlmostEqual(p["x"], q["x"], 6)
            self.assertAlmostEqual(p["y"], q["y"], 6)
            self.assertEqual(q["alpha"], 1.0)
        self.assertEqual(ld.sprites(19.0), [])

    def test_draw_composites_inside_the_plate(self):
        plate = np.zeros((60, 80, 3), np.float32)
        petals.draw(plate, [dict(x=40.0, y=30.0, size=16.0, angle=0.3, squash=1.0, alpha=1.0, depth=1.0)], lambda s: (1, 0.5, 0.5))
        self.assertGreater(plate[..., 0].max(), 0.9)
        self.assertEqual(plate[0, 0, 0], 0.0)
        petals.draw(plate, [dict(x=-50.0, y=30.0, size=16.0, angle=0.3, squash=1.0, alpha=1.0, depth=1.0)], lambda s: (1, 1, 1))   # outside: no error


class SwayTest(unittest.TestCase):
    def _sway(self):
        h, w = 96, 120
        wc = np.zeros((h, w), np.float32)
        wc[:50, 20:100] = 1.0
        wg = np.zeros((h, w), np.float32)
        wg[60:90, 5:15] = np.clip((89 - np.arange(60, 90)[:, None]) / 20, 0, 1)
        cover = np.zeros((h, w), np.float32)
        cover[:, 100:] = 1.0
        return Sway(wc, wg, cover, cell=12, root_x=10.0), wc

    def test_zero_outside_the_weights_and_bounded(self):
        sw, _ = self._sway()
        dx, dy = sw.field(3.7, 0.5)
        self.assertEqual(float(np.abs(dx[sw.amp_c + sw.amp_g < 1e-6]).max()), 0.0)
        self.assertLess(np.abs(dx).max(), 3.4 + 3.0 + 2.2 + 2.0)
        self.assertGreater(np.abs(dx).max(), 0.1)

    def test_periodic_in_the_loop(self):
        sw, _ = self._sway()
        a, b = sw.field(5.3, 0.4), sw.field(5.3 + 24.0, 0.4)
        self.assertTrue(np.allclose(a[0], b[0], atol=1e-4) and np.allclose(a[1], b[1], atol=1e-4))

    def test_cover_and_unweighted_pixels_do_not_move(self):
        sw, _ = self._sway()
        rng = np.random.default_rng(1)
        img = rng.integers(0, 255, (96, 120, 3), dtype=np.uint8)
        out = sw.apply(img, 2.2, 0.6)
        self.assertTrue((out[:, 100:] == img[:, 100:]).all())
        self.assertTrue((out[80:, 40:] == img[80:, 40:]).all())
        self.assertFalse((out[:40, 20:100] == img[:40, 20:100]).all())

    def test_the_root_of_a_tuft_stays(self):
        sw, _ = self._sway()
        self.assertLess(float(sw.amp_g[88 // 12 + 1:, :].max()), 0.02)


class LightTest(unittest.TestCase):
    def _pics(self):
        rng = np.random.default_rng(2)
        h, w = 96, 128
        base = 0.35 + 0.4 * rng.random((h, w, 1)).astype(np.float32) * np.array([1.0, 0.8, 0.9], np.float32)
        day = np.clip(base, 0, 1).astype(np.float32)
        night = day * np.array([0.18, 0.17, 0.25], np.float32)
        yy, xx = np.mgrid[0:h, 0:w]
        lamp = np.exp(-(((xx - 90) / 10.0) ** 2 + ((yy - 20) / 8.0) ** 2))[..., None] * np.array([0.8, 0.6, 0.3], np.float32)
        night = np.clip(night + lamp, 0, 1).astype(np.float32)
        return day, night

    def test_full_light_is_the_night_picture_and_no_light_is_the_day(self):
        day, night = self._pics()
        s = sl.StreetLight(day, night, zone_boxes={"vending": (0, 70, 20, 96), "windows": (0, 50, 60, 70)})
        n = s.plate(0.0, 0, 0, 1, 1, 1)
        self.assertLess(float(np.abs(n - night).mean()), 0.02)
        d = s.plate(1.0, 0, 0, 0, 0, 0, cloud_t=None)
        self.assertLess(float(np.abs(d - day).max()), 1e-5)

    def test_the_lamp_adds_light_only_where_the_night_has_it(self):
        day, night = self._pics()
        s = sl.StreetLight(day, night, zone_boxes={"vending": (0, 70, 20, 96), "windows": (0, 50, 60, 70)})
        on, off = s.plate(0.0, 0, 0, 1, 0, 0), s.plate(0.0, 0, 0, 0, 0, 0)
        diff = (on - off).mean(-1)
        self.assertGreater(diff[20, 90], 0.2)
        self.assertLess(float(np.abs(diff[60:, :60]).max()), 0.02)

    def test_light_never_bleaches_and_seam_frames_match(self):
        day, night = self._pics()
        s = sl.StreetLight(day, night, zone_boxes={"vending": (0, 70, 20, 96), "windows": (0, 50, 60, 70)})
        f = s.plate(0.5, 1.0, 0.0, 1, 1, 1)
        self.assertLessEqual(float(f.max()), 1.0)
        self.assertGreaterEqual(float(f.min()), 0.0)
        a = s.plate(1.0, 0, 0, 0, 0, 0, cloud_t=0.0 / 24)
        b = s.plate(1.0, 0, 0, 0, 0, 0, cloud_t=24.0 / 24 % 1.0)
        self.assertTrue(np.allclose(a, b))


if __name__ == "__main__":
    unittest.main()
