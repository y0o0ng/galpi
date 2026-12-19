"""plan-street: one day on a cherry-blossom lane in 24 s, a seamless loop (24 fps, 576 frames), frame f = a pure function of f.
A student crosses by day, the light goes (dusk, lamp, windows, vending machine), an office worker walks home, stops under the
blossoms and looks up, dawn brings the day back. Petals blow, fall and are kicked up by the steps.

    nice -n 19 .venv/bin/python svg/plan_street.py [--size half|full] [--frames 0:576 | 100,200,300] [--outdir work/plan-street]
    nice -n 19 .venv/bin/python svg/plan_street.py --timeline work/plan-street/timeline.json     # the events, no rendering
    nice -n 19 .venv/bin/python svg/plan_street.py --report                                       # the schedule in numbers

Writes <outdir>/frames/####.png, <outdir>/passes/I####.png (object ids for the ASCII look), N####.png (normals of the walkers) and
<outdir>/passes/camera.json. File number = position in the list of rendered frames + 1 (0..575 -> 0001..0576). --size half renders
everything at full size and scales the result to 540 x 720 (ids and normals by nearest neighbour). --workers N (default 8).

Parts: svg/walker.py (people), svg/petals.py (wind, falling petals, kicks, landing), svg/sway.py (sway in place),
svg/street_light.py (the day curve and the three lights), svg/street_timeline.py (the schedule), svg/street_stage.py (pictures, object map).
"""
import argparse
import json
import math
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from street_timeline import Timeline  # noqa: E402
from street_lane import LANE  # noqa: E402

# ============ the timeline: what happens, and when (24 s loop, 24 fps) ============
tl = Timeline(seconds=24, fps=24)                       # a 24 s loop
tl.gust(at=0.0, strength=0.8)                           # petals blow (from 23 s)
student = tl.walker("student", lane=LANE)               # by day: a schoolchild
student.cross(at=1.2, start_x=905, end_x=-60, speed=1.0)   # walks the lane
tl.gust(at=5.0, strength=0.6)
tl.daylight.fade(to="night", start=6.5, end=10.5)       # the sun goes
tl.lamp.on(at=8.5)                                      # street lamp
tl.windows.on(at=8.8)                                   # upper windows
tl.vending.on(at=9.0)                                   # vending machine
tl.daylight.hold("night", 10.5, 18.5)                   # night
office = tl.walker("office", lane=LANE)                 # by night: coming home
office.cross(at=11.9, start_x=905, end_x=-60)
office.stop(x=590, hold=1.8)                            # under the blossoms
office.look_up(at=14.9, until=15.9)                     # looks up at them
office.petals_land(at=15.2, n=3)                        # petals on the shoulders
tl.gust(at=16.5, strength=0.7)
tl.daylight.fade(to="day", start=18.5, end=23.0)        # dawn
tl.lamp.off(at=20.5)
tl.windows.off(at=20.8)
tl.vending.dim(at=21.5)
# ============ end of the timeline ============

import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402
import walker as wk  # noqa: E402
import petals as pt  # noqa: E402
import street_light as sl  # noqa: E402
import street_stage as ss  # noqa: E402
from sway import Sway, _box  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
FOLDER = os.path.join(HERE, "..", "work", "plan-street")
PX = 183.0                    # the old constant scale: only a reference for sizes that were set by hand (petals, shadows)
LAMP_XY = (675.0, 60.0)       # the lamp head on the frame
POLE_D = LANE.f * LANE.hc / (1200.0 - LANE.yh)     # depth of the pole's foot (row 1200) in metres
LAMP_H = (1200.0 - 60.0) / ((1200.0 - LANE.yh) / LANE.hc)   # the lamp head's height from the pole: 3.9 m
W, H = ss.FW, ss.FH
DAY_AMB, NIGHT_AMB = np.array([0.80, 0.82, 0.88]), np.array([0.13, 0.135, 0.20])
KICK_GAIN = 1.55             # kicked petals: the carpet's colour x this (the plan said +12 %: lost in the carpet's texture)
KICK_NIGHT = 0.7             # how far a kicked petal goes from the carpet's colour to the lit petal's pink at night
PETAL_COL = np.array([1.0, 0.87, 0.91], np.float32)


class Street:
    def __init__(self, folder=FOLDER):
        self.stage = st = ss.Stage(folder)
        self.light = sl.StreetLight(st.day, st.night)
        self.wind = pt.Wind(tl.wind_gusts, tl.seconds)
        rng = np.random.default_rng(11)
        can = st.mask("canopy")
        below = np.zeros_like(can)
        below[:-6] = ~can[6:]
        edge = np.argwhere(can & below)
        edge = edge[(edge[:, 0] > 300) & (edge[:, 1] < 1000)]
        edge = edge[rng.choice(len(edge), 3000, replace=False)]
        self.petals = pt.PetalField(edge[:, ::-1].astype(float), self.wind, n=150, seed=7, period=tl.seconds)
        yy = np.arange(H, dtype=np.float32)[:, None]
        shrub = st.mask("shrub") & (st.cover < 0.5)
        base = np.where(shrub.any(0), (shrub * yy).max(0), 0)[None, :]
        wg = shrub * np.clip((base - yy) / 50.0, 0, 1)
        self.sway = Sway(_box(can.astype(np.float32), 5), wg.astype(np.float32), st.cover)
        self._shape_lamp_light()
        self.elamp_small = sl._small(self.light.E["lamp"].astype(np.float32)) @ sl.LUM
        self.walkers = {n: wk.Walker(n, PX, lane=LANE) for n in tl.walkers}
        self.kicks = pt.Kicks(self._kick_events(), tl.seconds)
        self.lands = []
        for n, w in tl.walkers.items():
            for at, cnt, leave in w.lands:
                self.lands.append(pt.Landing(at, cnt, leave if leave else w.tD, self._anchor(n), seed=int(at * 10),
                                       scale=LANE.scale(w.stop_x if w.stop_x is not None else 590.0) / PX))

    def _shape_lamp_light(self):
        """The night picture's lamp light, tamed for the ASCII look: the pool on the carpet is one long ellipse under the lamp (lower, it
        was the biggest bright area of the frame), and the pole is lit mostly at the arm, not all the way down."""
        E = self.light.E["lamp"].astype(np.float32)
        yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
        ground = np.clip((yy - 1095) / 20.0, 0, 1)
        ell = np.exp(-(((xx - 700) / 300.0) ** 2 + ((yy - 1230) / 85.0) ** 2) ** 1.0)
        pool = 1 - ground * (1 - 0.38 * ell)
        pole = self.stage.mask("pole")
        pk = 1 - pole * np.clip((yy - 330) / 500.0, 0, 1) * 0.65
        self.light.E["lamp"] = (E * (pool * pk)[..., None]).astype(np.float16)

    # -- walkers
    def _shoulder(self, name, t):
        w = tl.walkers[name]
        s = w.state(t)
        if not s["visible"]:
            return None
        p = wk.pose(self.walkers[name].person, s["c"], "walk", s["look"], wk.STRIDE, s["settle"])
        sh = p["shoulder"]
        return LANE.joint(s["x"], (sh[0] - 0.01, sh[1] - 0.02))

    def _anchor(self, name):
        return lambda t: self._shoulder(name, t)

    def _kick_events(self):
        ev = []
        for n, w in tl.walkers.items():
            wl = self.walkers[n]
            for t, c, foot in w.kicks():
                p = wk.pose(wl.person, c, "walk", 0.0, wk.STRIDE, 0.0)
                x = LANE.joint(w._x(c), (p[foot]["toe"][0], 0.0))[0]
                ev.append((t, x, float(LANE.row(x)), LANE.scale(x) / PX, int(round(t * 480))))
        return ev

    def _ambient(self, L, dusk, dawn):
        a = DAY_AMB ** L * NIGHT_AMB ** (1 - L)
        return a * (1 + dusk * (sl.DUSK_TINT - 1) * 0.7) * (1 + dawn * (sl.DAWN_TINT - 1) * 0.7)

    def frame(self, f):
        """-> (rgb uint8 (H, W, 3), ids uint8 (H, W), normals uint8 (H, W, 3)) of frame f (0-based)."""
        t = (f % tl.frames) / tl.fps
        L, du, da = tl.L(t), tl.dusk(t), tl.dawn(t)
        lamp, win, vend = (tl.switch_value(n, t) for n in ("lamp", "windows", "vending"))
        ph = 2 * math.pi * t / tl.seconds
        breath_l = 1 - 0.05 * (0.5 + 0.5 * math.sin(6 * ph))
        breath_v = 1 - 0.04 * (0.5 + 0.5 * math.sin(8 * ph + 1.0))
        env = self.wind.envelope(t)
        plate = self.light.plate(L, du, da, lamp, win, vend * breath_v, cloud_t=t / tl.seconds, breath=breath_l)
        u8 = (plate * 255 + 0.5).astype(np.uint8)
        u8 = self.sway.apply(u8, t, env)
        plate = u8.astype(np.float32) / 255
        ids = self.stage.ids.copy()
        nrm = np.zeros((H, W, 3), np.uint8)
        psmall = sl._small(plate)
        cover = self.stage.cover
        # how lit a petal in the air is: the ambient of the day curve plus the street lamp's glow (not the windows' or the vending machine's)
        petal_light = np.clip(self.light.gain_small(L, du, da, 0.0) @ sl.LUM * 1.0 + 0.9 * lamp * breath_l * self.elamp_small, 0, 1)

        def colour(sp):
            i, j = min(psmall.shape[0] - 1, max(0, int(sp["y"]) // 8)), min(psmall.shape[1] - 1, max(0, int(sp["x"]) // 8))
            loc = psmall[i, j]
            if sp["kind"] == "kick":
                cap = PETAL_COL * min(1.0, float(petal_light[i, j]) * 1.08)
                base = np.minimum(loc * KICK_GAIN + 0.03, cap)         # the carpet's own colour, brighter (never past a lit petal's pink)
                return base + (cap - base) * KICK_NIGHT * (1 - L)      # at night a single petal needs more of the light it is in to be seen apart from the carpet
            c = np.clip(PETAL_COL * sp["tint"] * min(1.0, float(petal_light[i, j]) * 1.08), 0, 1)
            capped = np.minimum(c, loc * 1.6 + 0.02)                  # at night: never far above the place it floats over, a dim petal, not a grey oval
            out = capped + (c - capped) * L ** 2                      # by day the petal is as bright as it was (the cap only comes in as the light goes)
            yi, xi = min(H - 1, max(0, int(sp["y"]))), min(W - 1, max(0, int(sp["x"])))
            if ids[yi, xi] == 6 and L < 1.0:                          # a petal in front of a walker is lit like the walker (it was a dark stain on a lit coat at night)
                out = out + (np.clip(loc * np.array([1.12, 1.02, 1.08], np.float32), 0, 1) - out) * (1 - L)
            return out

        sprites = self.petals.sprites(t)
        pt.draw(plate, [s for s in sprites if s["depth"] < 1.0], colour, cover, ids=ids)
        amb = self._ambient(L, du, da)
        amb_w = amb + (1 - L) * np.array([0.12, 0.125, 0.16])      # the dark of the lane is never black on a body: the street's glow
        for n, w in tl.walkers.items():
            s = w.state(t)
            if not s["visible"]:
                continue
            wl = self.walkers[n]
            try:
                Ly = wl.layers(s["c"], s["x"], LANE.row(s["x"]), "walk", s["look"], settle=s["settle"])
            except Exception:
                continue
            x0, y0, x1, y1 = Ly["box"]
            if x1 <= x0 or y1 <= y0:
                continue
            sl_ = (slice(y0, y1), slice(x0, x1))
            a = Ly["color"][..., 3] * (1 - cover[sl_])
            x = s["x"]
            fy, px_m = LANE.row(x), LANE.scale(x)
            kl = math.exp(-((x - LAMP_XY[0]) / 420.0) ** 2) * lamp * breath_l       # the lamp's reach on a body: under its head, not the whole lane
            kv = math.exp(-(max(0.0, x - 215.0) / 230.0) ** 2) * vend * breath_v
            ld = (-(x - LAMP_XY[0]) / 400.0, 1.0, 0.55)
            lights = [((0.3, 1.0, 0.7), (1.0, 0.98, 0.95), 0.24 * L), ((0.0, -1.0, 0.4), (0.95, 0.6, 0.65), 0.14 * L),
                      ((-1.0, 0.0, 0.45), (0.62, 0.82, 1.0), 0.60 * kv)]
            hz = ((0.62, 0.62, 0.66), 0.06 * L)
            rgb = wk.shade(Ly["color"], Ly["normal_f"], Ly["ids"], tuple(amb_w), lights, haze=hz)
            if kl > 0.002:                    # the lamp hangs 3.9 m up: it lights the head and shoulders, less the legs
                rgb_l = wk.shade(Ly["color"], Ly["normal_f"], Ly["ids"], tuple(amb_w), lights + [(ld, (1.0, 0.76, 0.42), 1.3 * kl)], haze=hz)
                rows = (np.arange(y0, y1, dtype=np.float32) - fy)[:, None]
                hf = np.clip(0.4 + 0.6 * (-rows / (px_m * wl.person["height"])), 0.4, 1.0)[..., None]
                rgb = rgb + (rgb_l - rgb) * hf
            h_, w_ = y1 - y0, x1 - x0
            sh = wk.contact_shadow((h_, w_), Ly["feet"], px_m, 0.42 * L + 0.5 * (1 - L), origin=(x0, y0))
            if lamp > 0.01:
                sil = (Ly["ids"] > 0).astype(np.float32)
                sh = np.maximum(sh, wk.cast_shadow(sil, fy, LAMP_XY[0], LAMP_H, max(0.0, LANE.depth(x) - POLE_D), px_m, LANE.depth_row_per_m(x), 0.55 * lamp, origin=(x0, y0)))
            plate[sl_] = plate[sl_] * (1 - (sh * (1 - cover[sl_]))[..., None]) 
            plate[sl_] = plate[sl_] * (1 - a[..., None]) + rgb * a[..., None]
            live = (Ly["ids"] > 0) & (a > 0.5)
            ids[sl_][live] = Ly["ids"][live]
            nrm[sl_][live] = Ly["normal"][live]
        psmall = sl._small(plate)                                     # petals in front of a walker take the colour of the walker, not of the wall behind (dark stains on a lit coat)
        near = [s for s in sprites if s["depth"] >= 1.0]
        pt.draw(plate, near, colour, cover, cover_below=0.0, ids=ids)
        pt.draw(plate, self.kicks.sprites(t), colour, cover, cover_below=1.01, ids=ids)
        lands = [s for ld in self.lands for s in ld.sprites(t)]
        pt.draw(plate, lands, lambda sp: np.clip(PETAL_COL * np.minimum(1.0, 0.25 + 0.75 * amb / DAY_AMB), 0, 1))
        rgb8 = (np.clip(plate, 0, 1) * 255 + 0.5).astype(np.uint8)
        return rgb8, ids, nrm


# ---------------------------------------------------------------- the events for the panel and the sound
def timeline_json():
    """tl.events() plus what the sound needs: one event per footfall (`<walker>_step_<n>`, at the instant a foot leaves the ground,
    which is when the other one lands) and "wind", one value per frame (0.25 calm + the gusts' envelope, the same Wind the petals use)."""
    out = tl.events()
    for n, w in tl.walkers.items():
        for k, (t, c, foot) in enumerate(w.kicks()):
            f = int(round(t * tl.fps)) % tl.frames
            out["events"].append({"name": "%s_step_%d" % (n, k + 1), "start": f, "end": f + 2})
    out["events"].sort(key=lambda e: (e["start"], e["name"]))
    wind = pt.Wind(tl.wind_gusts, tl.seconds)
    out["wind"] = [round(0.25 + 0.75 * wind.envelope(f / tl.fps), 4) for f in range(tl.frames)]
    return out


# ---------------------------------------------------------------- output
_S = None


def _init():
    global _S
    _S = Street()


def _job(a):
    k, f, outdir, half = a
    rgb, ids, nrm = _S.frame(f)
    if half:
        rgb = np.asarray(Image.fromarray(rgb).resize((W // 2, H // 2), Image.LANCZOS))
        ids = np.asarray(Image.fromarray(ids).resize((W // 2, H // 2), Image.NEAREST))
        nrm = np.asarray(Image.fromarray(nrm).resize((W // 2, H // 2), Image.NEAREST))
    Image.fromarray(rgb).save(os.path.join(outdir, "frames", "%04d.png" % (k + 1)))
    Image.fromarray(ids).save(os.path.join(outdir, "passes", "I%04d.png" % (k + 1)))
    Image.fromarray(nrm).save(os.path.join(outdir, "passes", "N%04d.png" % (k + 1)))
    return k


def parse_frames(s, n):
    if ":" in s:
        a, b = s.split(":")
        return list(range(int(a or 0), int(b or n)))
    return [int(v) for v in s.split(",")]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--size", choices=["full", "half"], default="full")
    ap.add_argument("--frames", default="0:%d" % tl.frames, help="a:b or a comma list of frames 0..575")
    ap.add_argument("--outdir", default=FOLDER)
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--timeline", help="write the events (json) to this path; renders nothing")
    ap.add_argument("--report", action="store_true")
    a = ap.parse_args()
    if a.timeline:
        os.makedirs(os.path.dirname(os.path.abspath(a.timeline)), exist_ok=True)
        json.dump(timeline_json(), open(a.timeline, "w"), indent=1)
        return
    if a.report:
        for n, w in tl.walkers.items():
            print(n, "on the lane", [round(v, 2) for v in w.span()], "stop" if w.stop_x is not None else "", 
                  [round(v, 2) for v in (getattr(w, "tA", 0), getattr(w, "tS", 0), getattr(w, "tD", 0), getattr(w, "tE", 0))])
        return
    frames = parse_frames(a.frames, tl.frames)
    for sub in ("frames", "passes"):
        os.makedirs(os.path.join(a.outdir, sub), exist_ok=True)
    json.dump({"rotation": [[1, 0, 0], [0, 1, 0], [0, 0, 1]]}, open(os.path.join(a.outdir, "passes", "camera.json"), "w"))
    t0 = time.time()
    jobs = [(k, f, a.outdir, a.size == "half") for k, f in enumerate(frames)]
    import multiprocessing as mp
    if a.workers <= 1 or len(jobs) == 1:
        _init()
        for j in jobs:
            _job(j)
    else:
        _init()
        ctx = mp.get_context("fork")
        with ctx.Pool(a.workers) as pool:
            for k in pool.imap(_job, jobs, chunksize=2):
                if k % 50 == 0:
                    print("frame", k, "/", len(jobs), flush=True)
    dt = time.time() - t0
    print("%d frames in %.1f s (%.2f s per frame wall, %d workers)" % (len(jobs), dt, dt / len(jobs), a.workers))


if __name__ == "__main__":
    main()
