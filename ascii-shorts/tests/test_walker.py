import math
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "svg"))
import numpy as np  # noqa: E402
import walker  # noqa: E402

S = 183.0


class WalkerTest(unittest.TestCase):
    def test_planted_feet_do_not_slide(self):
        for per in walker.PEOPLE.values():
            last, worst, n = {}, 0.0, 0
            for i in range(24 * 4 + 1):
                c = i / 24
                p = walker.pose(per, c)
                for side in ("near", "far"):
                    d = p[side]
                    for k in ("heel", "toe"):
                        g, y = p["ground"] + d[k][0], d[k][1]
                        if d["planted"] and y < 5e-4:
                            if (side, k) in last and c - last[(side, k)][1] < 1.5 / 24:
                                n += 1
                                worst = max(worst, abs(g - last[(side, k)][0]) * S)
                            last[(side, k)] = (g, c)
            self.assertGreater(n, 40)
            self.assertLess(worst, 0.01)            # px per frame

    def test_feet_never_below_ground_and_swing_clears(self):
        per = walker.PEOPLE["student"]
        low, swing_max = 9, 0
        for i in range(48):
            p = walker.pose(per, i / 24)
            for side in ("near", "far"):
                d = p[side]
                low = min(low, d["heel"][1], d["toe"][1])
                if not d["planted"]:
                    swing_max = max(swing_max, d["ankle"][1])
        self.assertGreaterEqual(low, -1e-9)
        self.assertGreater(swing_max, 0.08)

    def test_always_a_foot_down_and_legs_keep_length(self):
        for per in walker.PEOPLE.values():
            H = per["height"]
            for i in range(48):
                p = walker.pose(per, i / 24)
                self.assertTrue(p["near"]["planted"] or p["far"]["planted"])
                for side in ("near", "far"):
                    d = p[side]
                    self.assertAlmostEqual(math.dist(p["hip"], d["knee"]), walker.THIGH * H, 6)
                    self.assertAlmostEqual(math.dist(d["knee"], d["ankle"]), walker.SHANK * H, 4)

    def test_periodic_one_cycle(self):
        per = walker.PEOPLE["office"]
        a, b = walker.pose(per, 0.37), walker.pose(per, 1.37)
        self.assertAlmostEqual(b["ground"] - a["ground"], walker.STRIDE, 9)
        self.assertAlmostEqual(a["near"]["ankle"][0], b["near"]["ankle"][0], 9)
        self.assertAlmostEqual(a["hip"][1], b["hip"][1], 9)

    def test_stand_and_lookup(self):
        per = walker.PEOPLE["office"]
        s = walker.pose(per, 0, "stand")
        u = walker.pose(per, 0, "stand", look=1.0)
        self.assertTrue(s["near"]["planted"] and s["far"]["planted"])
        self.assertGreater(u["head_pitch"], s["head_pitch"] + 30)
        self.assertLess(u["head"][0], s["head"][0])           # head goes back

    def test_passes_line_up_and_scale_with_height(self):
        sizes = {}
        for name in walker.PEOPLE:
            w = walker.Walker(name, S)
            L = w.layers(0.3, 400, 800)
            x0, y0, x1, y1 = L["box"]
            alpha = L["color"][..., 3] > 0.5
            ids = L["ids"] > 0
            self.assertLess(np.abs(alpha ^ ids).sum() / max(ids.sum(), 1), 0.02)
            self.assertTrue(((L["height"] > 0.2) <= (ids | (L["height"] <= 0.2))).all())
            self.assertTrue(set(np.unique(L["ids"])) <= {0, walker.ID_WALKER})
            self.assertTrue((L["normal"][~ids] == 0).all())
            rows = np.nonzero(ids.any(1))[0]
            sizes[name] = (rows.max() - rows.min() + 1) / S
        self.assertAlmostEqual(sizes["student"], 1.55, delta=0.08)
        self.assertAlmostEqual(sizes["office"], 1.70, delta=0.08)

    def test_facing_flips_and_is_deterministic(self):
        a = walker.Walker("student", S, facing=-1).layers(0.2, 500, 800)["ids"]
        b = walker.Walker("student", S, facing=-1).layers(0.2, 500, 800)["ids"]
        r = walker.Walker("student", S, facing=1).layers(0.2, 500, 800)
        self.assertTrue((a == b).all())
        # the ground-contact foot of the mirrored walker is on the other side of the hip
        self.assertNotEqual(np.nonzero(a.any(0))[0].mean() - 500, np.nonzero(r["ids"].any(0))[0].mean() - 500)


if __name__ == "__main__":
    unittest.main()
