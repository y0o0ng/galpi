"""M1/M2: the koi school of svg/pond_bg.py swimming in the slanted perspective of the background: a seamless 30 s loop (24 fps, 720 frames), frame f = a pure function of f.

    nice -n 19 .venv/bin/python svg/koi_swim.py [--size full|half] [--frames 0:720 | 0,120,240] [--shimmer] [--outdir work/koi-swim]
    nice -n 19 .venv/bin/python svg/koi_swim.py --search           # start offsets that keep the school apart
    nice -n 19 .venv/bin/python svg/koi_swim.py --timeline work/koi-swim/timeline.json   # the events (pads, sound), no rendering
    nice -n 19 .venv/bin/python svg/koi_swim.py --report          # when each koi is on a pad, speed, depth

Frames are posed by index f = 0..719 (frame 720 == frame 0, the seam); the file number is f + 1 (0001.png = f 0).
Writes <outdir>/frames/####.png, <outdir>/passes/I####.png (0 water, 2 koi, 3 pad/lotus; water where a strong highlight
crosses a koi), <outdir>/passes/N####.png (koi normals, 0 elsewhere) and <outdir>/camera.json (also in passes/, where clip.py reads it).
The still of svg/pond_bg.py is the same look; this file only moves the koi (the look functions are imported from there).
"""
import argparse
import io
import json
import math
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np  # noqa: E402
from PIL import Image, ImageFilter  # noqa: E402
import kit  # noqa: E402
import koi_pond as kp  # noqa: E402
import pond_bg as pb  # noqa: E402

# ---------------------------------------------------------------- the look: the slant, the pads, the koi themselves

# The water is seen at a slant. Measured on the isolated pads of work/svg-koi/ref-material.png (see README of M2 / the report):
#   squash q(y) = pad height / pad width = q0 + q1*y   (0.50 at the top, 0.76 at the bottom; r = 0.84 over 14 pads)
#   scale s(y)  = s0 + s1*y   (1.0 at mid-height y = 720; the isolated pads show no clean trend in width, because the near
#                 ones are merged into blobs, so s is set from the bands' largest pads: ~100 px wide at the top, ~190 at the bottom)
PERSPECTIVE = dict(s0=0.80, s1=0.000278, q0=0.5016, q1=0.000177)

# lily pads the koi slide under (centre x, y in the 1080x1440 frame, measured from the cleaned mask; the mask itself is laid over the koi)
PADS = {
    "top-left":    (239, 382),
    "top-left-2":  (226, 275),
    "left-mid":    (96, 723),
    "left-low":    (81, 838),
    "right-mid":   (937, 686),
    "right-low":   (945, 959),
    "low-right-a": (780, 1009),
    "low-right-b": (834, 1049),
}

# Everything below lives in POND coordinates (the ground seen from above): X = screen x at mid-height, Y = a ground depth.
# Screen: y from Y by the perspective above, x = 540 + (X - 540)*s(y), size x s(y), screen-vertical x q(y) about the koi centre.
# So a far koi is smaller, flatter and moves slower on screen than a near one at the same pond speed.
#
# each koi: what it looks like and its closed path (what it does in time is in SWIM, in the timeline below).
#   L       body length in pond units (= screen px when it swims across the screen at mid-height)
#   path    shape "ellipse" | "bean" (kidney, bean = how much) | "eight" (figure 8); cx, cy = where the path's centre lies on
#           the SCREEN (px); rx, ry = radii in pond units (ry looks like ry*s*q on screen: ~0.63*ry at mid-height); tilt in degrees;
#           start = where on the path it is at frame 0, as a fraction of the path length
#   laps    whole rounds per loop (1 or 2); the pace wobbles by speed_wobble (one slow swell per loop)
#   beats   whole tail beats per loop; turn_beats = extra beats spread over the loop in proportion to how hard it turns
#   depth   (middle, swing, cycles per loop, start): 0 shallow .. 1 deep. The bands do not overlap, so deeper koi are always drawn first.
#   wash    how much of the depth look (bluer, blurrier, dimmer) it gets: 1 = full, less for the pale koi so it does not turn into a ghost
#   under   the pads it passes under
KOI_LOOK = [
    dict(name="orange-big", pattern="orange", L=205, seed=31, bend=0.5, wash=1.0,
         path=dict(shape="bean", cx=560, cy=700, rx=200, ry=330, tilt=8, bean=0.3, start=0.919)),
    dict(name="pale", pattern="pale", L=165, seed=25, bend=0.4, wash=0.45,
         path=dict(shape="bean", cx=690, cy=560, rx=230, ry=200, tilt=5, bean=0.35, start=0.334)),
    dict(name="kohaku-left", pattern="kohaku", L=180, seed=23, bend=0.7, wash=1.0,
         path=dict(shape="eight", cx=300, cy=790, rx=230, ry=200, tilt=0, bean=0, start=0.519)),
    dict(name="orange-small", pattern="orange", L=150, seed=26, bend=-0.4, wash=1.0,
         path=dict(shape="ellipse", cx=360, cy=600, rx=150, ry=220, tilt=0, bean=0, start=0.16)),
    dict(name="orange-right", pattern="orange", L=186, seed=22, bend=-0.5, wash=1.0,
         path=dict(shape="ellipse", cx=720, cy=830, rx=250, ry=330, tilt=0, bean=0, start=0.597)),
    dict(name="kohaku-top", pattern="kohaku", L=165, seed=24, bend=-0.6, wash=1.0,
         path=dict(shape="bean", cx=470, cy=440, rx=260, ry=200, tilt=-8, bean=-0.35, start=0.727)),
    dict(name="gold", pattern="gold", L=170, seed=27, bend=0.5, wash=0.8,
         path=dict(shape="ellipse", cx=500, cy=1060, rx=150, ry=130, tilt=0, bean=0, start=0.889)),
    dict(name="ink", pattern="ink", L=195, seed=28, bend=0.5, wash=1.0,
         path=dict(shape="bean", cx=520, cy=940, rx=270, ry=280, tilt=-5, bean=0.3, start=0.295)),
]

# background life (--shimmer): the background's own highlights drift by a slow periodic displacement (px at full size).
SHIMMER = dict(amp=4.0, cycles=(1, 2, 3), twinkle=0.12, wavelength=(330, 210, 140))

# ============ the timeline: what moves, and when (30 s loop, 24 fps) ============
FPS, LOOP = 24, 720      # frames; every cycle is a whole number per loop: frame 720 == 0
# per koi: laps | wobble of its pace | tail beats | extra beats in turns | depth (middle,
# swing, cycles per loop, start: 0 shallow .. 1 deep) | the lily pads it slips under
SWIM = {
    "orange-big":   (1, .012, 22, 2, (.15,.04,1,.0)),
    "pale":         (1, .015, 20, 2, (.27,.04,2,.1)),
    "kohaku-left":  (1, .012, 28, 3, (.39,.04,2,.25), "left-low left-mid"),
    "orange-small": (2, .012, 30, 2, (.51,.04,1,.4)),
    "orange-right": (1, .012, 26, 2, (.62,.04,1,.5), "right-mid right-low"),
    "kohaku-top":   (2, .012, 34, 3, (.73,.04,1,.75), "top-left"),
    "gold":         (2, .012, 24, 2, (.84,.04,2,.3)),
    "ink":          (1, .012, 21, 2, (.94,.03,1,.6), "low-right-a low-right-b"),
}
# ====================================================================
KOI = []
for _k in KOI_LOOK:
    _laps, _wobble, _beats, _turn, _depth, *_under = SWIM[_k["name"]]
    KOI.append(dict(_k, laps=_laps, speed_wobble=_wobble, beats=_beats, turn_beats=_turn, depth=_depth,
                    under=_under[0].split() if _under else []))

W, H = pb.W, pb.H
TAU = 2 * math.pi


_YS = np.arange(-300, 1800, 1.0)


def s_of(y):
    return PERSPECTIVE["s0"] + PERSPECTIVE["s1"] * np.clip(y, 0, H)


def q_of(y):
    return PERSPECTIVE["q0"] + PERSPECTIVE["q1"] * np.clip(y, 0, H)


# pond depth Y of a screen row y: dY = dy / (s q), so Y == y at mid-height; _YS/_YT tabulate it for both directions
_YT = np.cumsum(1.0 / (s_of(_YS) * q_of(_YS)))
_YT = _YT - np.interp(720, _YS, _YT) + 720


def ground_y(y):
    return float(np.interp(y, _YS, _YT))


def screen_y(Y):
    return float(np.interp(Y, _YT, _YS))


def to_screen(X, Y):
    """Pond (X, Y) -> screen (x, y, s, q) at that place."""
    y = screen_y(Y)
    s_ = float(s_of(y))
    return 540 + (X - 540) * s_, y, s_, float(q_of(y))


def path_pos(P, u):
    """Position on a closed path in POND coordinates for u in 0..1 (u is the fraction of one lap)."""
    th = TAU * u
    if P["shape"] == "ellipse":
        x, y = P["rx"] * math.cos(th), P["ry"] * math.sin(th)
    elif P["shape"] == "bean":
        x, y = P["rx"] * math.cos(th), P["ry"] * (math.sin(th) + P["bean"] * math.cos(2 * th))
    else:   # eight
        x, y = P["rx"] * math.sin(th), P["ry"] * math.sin(2 * th)
    c, s_ = math.cos(math.radians(P["tilt"])), math.sin(math.radians(P["tilt"]))
    gx, gy = 540 + (P["cx"] - 540) / float(s_of(P["cy"])), ground_y(P["cy"])
    return gx + c * x - s_ * y, gy + s_ * x + c * y


_ARC = {}


def even_u(k, u):
    """Path parameter for a fraction u of the arc length, so the koi covers equal distances in equal time."""
    key = k["name"]
    if key not in _ARC:
        n = 4000
        pts = np.array([path_pos(k["path"], i / n) for i in range(n + 1)])
        _ARC[key] = np.concatenate([[0.0], np.cumsum(np.hypot(*np.diff(pts, axis=0).T))])
        _ARC[key] /= _ARC[key][-1]
    whole, frac = divmod(u, 1.0)
    return whole + float(np.interp(frac, _ARC[key], np.linspace(0, 1, len(_ARC[key]))))


def lap_u(k, f):
    """Parameter along the path at frame f: whole laps per loop, equal pond distance per frame, a slow pace swell once per loop."""
    return even_u(k, k["laps"] * f / LOOP + k["path"]["start"] + k["speed_wobble"] * math.sin(TAU * f / LOOP + k["seed"]))


def heading(k, f):
    """Clockwise degrees from 'up' (kit.koi frame, in pond coordinates), along the path tangent."""
    a, b = path_pos(k["path"], lap_u(k, f - 0.5)), path_pos(k["path"], lap_u(k, f + 0.5))
    return math.degrees(math.atan2(b[0] - a[0], -(b[1] - a[1])))


def turn_rate(k, f):
    """|change of heading| per frame (radians), unwrapped."""
    d = math.radians(heading(k, f + 1) - heading(k, f))
    d = (d + math.pi) % TAU - math.pi
    return abs(d)


_TURN = {}


def turn_cum(k, f):
    """Total turning so far at frame f (cumulative |heading change|), tabulated once per koi."""
    key = k["name"]
    if key not in _TURN:
        t = np.concatenate([[0.0], np.cumsum([turn_rate(k, i) for i in range(LOOP)])])
        _TURN[key] = t
    t = _TURN[key]
    i = int(math.floor(f)) % LOOP
    base = (int(math.floor(f)) // LOOP) * t[-1]
    return base + t[i] + (f - math.floor(f)) * (t[i + 1] - t[i])


def tail_phase(k, f):
    """Travelling-wave phase: a whole number of beats per loop, plus extra beats in proportion to how much it has turned."""
    t = _TURN.get(k["name"])
    if t is None:
        turn_cum(k, 0)
        t = _TURN[k["name"]]
    return TAU * (k["beats"] * f / LOOP + k["turn_beats"] * turn_cum(k, f) / t[-1])


def depth_at(k, f):
    mid, swing, cyc, st = k["depth"]
    return mid + swing * math.sin(TAU * (cyc * f / LOOP + st))


def pose(k, f):
    gx, gy = path_pos(k["path"], lap_u(k, f))
    sx, sy, s_, q_ = to_screen(gx, gy)
    t = _TURN.get(k["name"])
    if t is None:
        turn_cum(k, 0)
        t = _TURN[k["name"]]
    # the body swings a little more in a hard turn
    harder = min(1.0, 14 * np.mean([turn_rate(k, f + j) for j in (-2, 0, 2)]))
    return dict(cx=sx, cy=sy, s=s_, q=q_, L=k["L"], angle=heading(k, f), pattern=k["pattern"], bend=k["bend"] * (1 + 0.5 * harder),
                seed=k["seed"], depth=depth_at(k, f), wash=k["wash"], phase=tail_phase(k, f))


def koi_svg(p, i, mode):
    """The koi drawn in pond coordinates at the origin, then scaled by s and squashed by q about its centre, placed on the screen."""
    inner = kit.koi(0, 0, p["L"], p["angle"], p["pattern"], p["bend"], p["seed"], mode=mode, uid=str(i), light=pb.LIGHT, phase=p["phase"])
    return f'<g transform="translate({p["cx"]:.2f},{p["cy"]:.2f}) scale({p["s"]:.4f},{p["s"] * p["q"]:.4f})">{inner}</g>'


# ------------------------------------------------------------------ the stage: everything that does not depend on f
def down(a, s):
    """Box-average by the integer factor s."""
    if s == 1:
        return a
    h, w = a.shape[0] // s * s, a.shape[1] // s * s
    a = a[:h, :w]
    return a.reshape(h // s, s, w // s, s, *a.shape[2:]).mean((1, 3))


class Stage:
    def __init__(self, size="full", shimmer=False):
        t0 = time.time()
        self.S = 0.5 if size == "half" else 1.0
        S = self.S
        bg = pb.load_bg()
        pad = pb.load_mask(bg)
        hl, delta = pb.highlights(bg, ~pad)
        pad_a = pb.blur(pad.astype(np.float64), 0.7)
        f = 2 if size == "half" else 1
        self.bg, self.hl, self.delta, self.pad_a = down(bg, f), down(hl, f), down(delta, f), down(pad_a, f)[:, :, None]
        self.pad = self.pad_a[:, :, 0] > 0.5
        self.Wo, self.Ho = self.bg.shape[1], self.bg.shape[0]
        self.water = ~self.pad
        self.shimmer = shimmer
        self.base_ids = np.zeros((self.Ho, self.Wo), np.uint8)
        self.base_ids[self.pad] = 3
        # pad-region table for the report (full-size mask)
        self.pad_full = pad
        yy, xx = np.mgrid[0:self.Ho, 0:self.Wo]
        self.grid = (xx.astype(np.float32), yy.astype(np.float32))
        self.setup_time = time.time() - t0

    # ---- one crop box (full-size coordinates, even numbers) around a koi
    def box(self, p):
        rx = (0.5 * p["L"] * 1.18 + 88) * p["s"]
        ry = (0.5 * p["L"] * 1.18 * p["q"] + 88) * p["s"]
        x0 = max(0, int(p["cx"] - rx) // 2 * 2)
        y0 = max(0, int(p["cy"] - ry) // 2 * 2)
        x1 = min(W, (int(p["cx"] + rx) + 1) // 2 * 2)
        y1 = min(H, (int(p["cy"] + ry) + 1) // 2 * 2)
        return x0, y0, x1, y1

    def render(self, inner, box, filt="", bgcol=None, crisp=False):
        x0, y0, x1, y1 = box
        S = self.S
        w, h = round((x1 - x0) * S), round((y1 - y0) * S)
        rect = f'<rect x="{x0}" y="{y0}" width="{x1-x0}" height="{y1-y0}" fill="{bgcol}"/>' if bgcol else ""
        svg = (f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="{x0} {y0} {x1-x0} {y1-y0}"'
               f'{" shape-rendering=\"crispEdges\"" if crisp else ""}>{filt}{rect}{inner}</svg>')
        im = Image.open(io.BytesIO(bytes(kp.render(svg, w, h)))).convert("RGBA")
        return np.asarray(im).astype(np.float64) / 255

    def sl(self, box):
        S = self.S
        x0, y0, x1, y1 = box
        return slice(round(y0 * S), round(y1 * S)), slice(round(x0 * S), round(x1 * S))

    # ---- the shimmering background highlights for frame f (full frame): returns bg, hl, delta
    def shimmered(self, f):
        sh = SHIMMER
        S = self.S
        g = 6
        gw, gh = self.Wo // g + 2, self.Ho // g + 2
        gx, gy = np.meshgrid(np.arange(gw) * g / S, np.arange(gh) * g / S)     # full-size coordinates
        dx = np.zeros_like(gx)
        dy = np.zeros_like(gx)
        for j, (cyc, wl) in enumerate(zip(sh["cycles"], sh["wavelength"])):
            ang = 0.9 + 2.1 * j
            kx, ky = math.cos(ang) * TAU / wl, math.sin(ang) * TAU / wl
            ph = TAU * cyc * f / LOOP
            dx += math.cos(ang + 1.0) * np.sin(kx * gx + ky * gy + ph + j)
            dy += math.sin(ang + 1.0) * np.cos(kx * gx - ky * gy + ph * 1.0 + 2 * j)
        amp = sh["amp"] * S / 1.5
        up = lambda a: np.asarray(Image.fromarray(a.astype(np.float32), "F").resize((gw * g, gh * g), Image.BILINEAR))[:self.Ho, :self.Wo]
        X, Y = self.grid
        sx = np.clip(X - up(dx) * amp, 0, self.Wo - 1.001)
        sy = np.clip(Y - up(dy) * amp, 0, self.Ho - 1.001)
        x0, y0 = sx.astype(np.int32), sy.astype(np.int32)
        fx, fy = (sx - x0)[:, :, None], (sy - y0)[:, :, None]
        src = np.concatenate([self.delta, self.hl[:, :, None]], 2).astype(np.float32)
        out = ((src[y0, x0] * (1 - fx) + src[y0, x0 + 1] * fx) * (1 - fy) + (src[y0 + 1, x0] * (1 - fx) + src[y0 + 1, x0 + 1] * fx) * fy)
        tw = 1 + sh["twinkle"] * np.sin(TAU * f / LOOP * 2 + up(dx) * 2.0)[:, :, None]
        out = out * tw * self.water[:, :, None]
        delta_w, hl_w = out[:, :, :3].astype(np.float64), np.clip(out[:, :, 3], 0, 1).astype(np.float64)
        bg = np.clip(self.bg - self.delta + delta_w, 0, 1)
        return bg, hl_w, delta_w

    # ---- one frame
    def frame(self, f):
        S = self.S
        pose_k = [pose(k, f) for k in KOI]
        order = sorted(range(len(KOI)), key=lambda i: -pose_k[i]["depth"])      # deepest first
        if self.shimmer:
            bgf, hl, delta = self.shimmered(f)
        else:
            bgf, hl, delta = self.bg, self.hl, self.delta
        img = bgf.copy()
        ids = self.base_ids.copy()
        ids_koi = np.zeros((self.Ho, self.Wo), np.uint8)
        kois = [pose_k[i] for i in order]
        boxes = [self.box(p) for p in kois]
        bg0 = self.bg

        def comp(dst, rgb, a):
            return dst * (1 - a[:, :, None]) + rgb * a[:, :, None]

        # shadows (all first, like the still)
        for j, (p, b) in enumerate(zip(kois, boxes)):
            d = p["depth"]
            off = (12 + 26 * d) * p["s"]          # the shadow's offset and blur scale with the koi's size on screen
            shf = f'<defs><filter id="ksh" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="{8*p["s"]:.2f}"/></filter></defs>'
            sh = koi_svg(p, j, "shadow")
            a = self.render(f'<g transform="translate({off*0.8:.1f},{off*p["q"]/0.63:.1f})" opacity="{0.38+0.12*d:.2f}" filter="url(#ksh)">{sh}</g>', b, shf)[:, :, 3]
            s = self.sl(b)
            sc = np.array([0.02, 0.10, 0.12])
            img[s] = comp(img[s], np.broadcast_to(sc, img[s].shape), a * (1 - hl[s] * 0.5))
        # the koi
        for j, (p, b) in enumerate(zip(kois, boxes)):
            d = p["depth"]
            s = self.sl(b)
            kid = self.render(koi_svg(p, j, "ids"), b, bgcol="#000", crisp=True)[:, :, 0] > 0
            # local water colour: ring around the koi, measured on a quarter-size crop
            q = 4
            kq = down(kid.astype(np.float64), q) > 0.3
            ring = pb.minmax(kq.astype(np.float64), max(1, round(30 * S / q)), True) & ~pb.minmax(kq.astype(np.float64), max(1, round(6 * S / q)), True)
            wq = down(self.water[s].astype(np.float64), q) > 0.5
            ring &= wq
            bq = down(bg0[s][:kq.shape[0] * q, :kq.shape[1] * q], q)
            tint = bq[ring].mean(0) if ring.sum() > 12 else bq[wq].mean(0)
            dw = d * p["wash"]           # the depth look; a pale koi gets less of it so it does not fade to a ghost
            filt = (f'<defs><filter id="uw" x="-25%" y="-25%" width="150%" height="150%" color-interpolation-filters="sRGB">'
                    f'<feColorMatrix type="saturate" values="{1.05-0.3*dw:.2f}" result="a"/>'
                    f'<feGaussianBlur in="a" stdDeviation="{(0.8+1.5*dw)*p["s"]:.2f}" result="b"/>'
                    f'<feFlood flood-color="{pb.hexc(tint*0.85)}" flood-opacity="{0.10+0.38*dw:.2f}" result="c"/>'
                    f'<feComposite in="c" in2="b" operator="in" result="e"/>'
                    f'<feMerge><feMergeNode in="b"/><feMergeNode in="e"/></feMerge></filter></defs>')
            r = self.render(f'<g filter="url(#uw)">{koi_svg(p, j, "color")}</g>', b, filt)
            a = r[:, :, 3]
            hc, dc = hl[s], delta[s]
            im = comp(img[s], r[:, :, :3], a)
            st_ = np.clip(hc * (0.35 + 0.6 * d) * a, 0, 1)
            g = (0.9 + 1.3 * d) * a[:, :, None]
            img[s] = np.clip(im + dc * g * 1.6 + (hc * st_)[:, :, None] * 0.12, 0, 1)
            sub = ids[s]
            sub[kid] = 2
            sub[(hc * (0.40 + 0.9 * d) > pb.STRONG) & kid] = 0
        # pads/lotus on top (the whole frame when the background moves, else only where koi can be)
        if self.shimmer:
            img = img * (1 - self.pad_a) + bg0 * self.pad_a
        else:
            for b in boxes:
                s = self.sl(b)
                img[s] = img[s] * (1 - self.pad_a[s]) + bg0[s] * self.pad_a[s]
        ids[self.pad] = 3
        # normals from the height pass, per crop, where the id is koi
        n8 = np.zeros((self.Ho, self.Wo, 3), np.uint8)
        # heights are drawn from the mapped koi; each koi's grey is scaled by its s(y) so a far koi is also a flatter dome
        hdefs = "<defs>" + "".join(f'<filter id="hs{j}" color-interpolation-filters="sRGB"><feComponentTransfer>'
                                    f'<feFuncR type="linear" slope="{p["s"]:.4f}"/><feFuncG type="linear" slope="{p["s"]:.4f}"/>'
                                    f'<feFuncB type="linear" slope="{p["s"]:.4f}"/></feComponentTransfer></filter>' for j, p in enumerate(kois)) + "</defs>"
        allh = "".join(f'<g filter="url(#hs{j})">{koi_svg(p, j, "height")}</g>' for j, p in enumerate(kois))
        for b in boxes:
            s = self.sl(b)
            g = self.render(allh, b, hdefs, bgcol="#000")[:, :, 0]
            h = pb.blur(g * kit.HEIGHT_PX_PER_LEVEL * S, 1.6 * S)
            nn, _ = kp.make_normal(h, ids[s])
            m = ids[s] == 2
            n8[s][m] = nn[m]
        return img, ids, n8, pose_k


def save_frame(out, f, img, ids, n8):
    n = f + 1
    os.makedirs(os.path.join(out, "frames"), exist_ok=True)
    os.makedirs(os.path.join(out, "passes"), exist_ok=True)
    pb.to_img(img).save(os.path.join(out, "frames", "%04d.png" % n))
    Image.fromarray(ids).save(os.path.join(out, "passes", "I%04d.png" % n))
    Image.fromarray(n8).save(os.path.join(out, "passes", "N%04d.png" % n))


def timeline(min_frames=10, merge_gap=24):
    """The events of the loop as json (frames 0-based, end exclusive), in the format blender/tram_stop.py writes, for the code panel
    (encode.SceneCodePanel) and the sound (sound.py). A koi is "under a pad" while its centre is on the pad mask (stretches closer than
    `merge_gap` frames join, shorter than `min_frames` are dropped): `under_<koi>` (`_2`, `_3` for its later stretches) from slipping
    under to coming out, `out_<koi>` (`_2`..) for the moment it comes out. A stretch over the seam is cut in two: `under_<koi>` is the part
    after frame 0 and `into_<koi>` the moment it slips under before the seam. Also the school's speed per frame (screen px, mean over koi)."""
    pad = pb.load_mask(pb.load_bg())
    ev, count = [], {}

    def add(name, a, b):
        ev.append({"name": name, "start": int(a), "end": int(b)})

    def nth(base, kn):
        count[(base, kn)] = count.get((base, kn), 0) + 1
        n = count[(base, kn)]
        return f"{base}_{kn}" + ("" if n == 1 else f"_{n}")

    xy = {}
    for k in KOI:
        pts = np.array([[pose(k, f)["cx"], pose(k, f)["cy"]] for f in range(LOOP)])
        xy[k["name"]] = pts
        on = np.array([bool(pad[int(min(H - 1, max(0, y))), int(min(W - 1, max(0, x)))]) for x, y in pts])
        runs, f = [], 0
        while f < LOOP:                                  # circular runs of "on", as (start, end) with end possibly past LOOP
            if on[f] and not on[f - 1]:
                g = f
                while on[g % LOOP]:
                    g += 1
                runs.append([f, g])
                f = g
            else:
                f += 1
        if on.all():
            runs = [[0, LOOP]]
        merged = []
        for r in runs:
            if merged and r[0] - merged[-1][1] <= merge_gap:
                merged[-1][1] = r[1]
            else:
                merged.append(r)
        if len(merged) > 1 and merged[0][0] + LOOP - merged[-1][1] <= merge_gap:
            merged[0][0] = merged[-1][0] - LOOP
            merged.pop()
        for a, b in merged:
            if b - a < min_frames:
                continue
            if a < 0:                                    # begins before frame 0: the seam cuts it
                a += LOOP
                b += LOOP
            if b > LOOP:
                add(nth("into", k["name"]), a, min(LOOP, a + 12))
                if b - LOOP > 0:
                    add(nth("under", k["name"]), 0, b - LOOP)
                    add(nth("out", k["name"]), b - LOOP, min(LOOP, b - LOOP + 12))
            else:
                add(nth("under", k["name"]), a, b)
                add(nth("out", k["name"]), b, min(LOOP, b + 12))
    ev.sort(key=lambda e: (e["start"], e["name"]))
    speed = [float(np.mean([np.hypot(*(xy[n][(f + 1) % LOOP] - xy[n][f])) for n in xy])) for f in range(LOOP)]
    return {"fps": FPS, "frames": LOOP, "events": ev, "school_speed": [round(v, 4) for v in speed]}


def report(stage):
    """Per koi: lap pace, how long its centre is on a pad, depth range, the pads it was meant to pass under."""
    print(f"loop {LOOP} frames = {LOOP/FPS:.0f} s at {FPS} fps")
    for k in KOI:
        pts = [pose(k, f) for f in range(LOOP)]
        xy = np.array([[p["cx"], p["cy"]] for p in pts])
        sp = np.hypot(*np.diff(np.vstack([xy, xy[:1]]), axis=0).T) * FPS
        on = [bool(stage.pad_full[int(min(H - 1, max(0, y))), int(min(W - 1, max(0, x)))]) for x, y in xy]
        under = {}
        for name, (px, py) in PADS.items():
            near = [f for f in range(LOOP) if math.hypot(xy[f][0] - px, xy[f][1] - py) < 70]
            if near:
                under[name] = (near[0], near[-1], len(near))
        dp = [p["depth"] for p in pts]
        print(f"{k['name']:13s} laps {k['laps']} beats {k['beats']}+{k['turn_beats']} speed {sp.min():.0f}..{sp.max():.0f} px/s "
              f"centre on pad {sum(on)} f  depth {min(dp):.2f}..{max(dp):.2f}  x {xy[:,0].min():.0f}..{xy[:,0].max():.0f} "
              f"y {xy[:,1].min():.0f}..{xy[:,1].max():.0f}  near pads (first, last, frames within 70px): {under}")


def search_starts(trials=60000, step=8, seed=1):
    """Random search of the start offsets (fraction of each path) that keeps the school apart on screen all loop long.
    Score = how much the koi bodies (radius ~0.32 L s on screen) overlap, summed over time and pairs; lower is better."""
    rng = np.random.default_rng(seed)
    n = 3600
    fs = np.arange(0, LOOP, step)
    fine = []
    for k in KOI:
        P = dict(k["path"])
        pts = np.array([path_pos(P, even_u(k, i / n)) for i in range(n)])      # positions at equal path-length steps
        w = np.array([k["laps"] * f / LOOP + k["speed_wobble"] * math.sin(TAU * f / LOOP + k["seed"]) for f in fs])
        fine.append((pts, w))
    rad = np.array([0.32 * k["L"] for k in KOI])

    def screen(i, st):
        pts, u = fine[i]
        idx = np.round(((u + st) % 1.0) * n).astype(int) % n
        gx, gy = pts[idx, 0], pts[idx, 1]
        y = np.interp(gy, _YT, _YS)
        sc = s_of(y)
        return 540 + (gx - 540) * sc, y, sc

    best = None
    cache = {}
    for t in range(trials):
        st = rng.random(len(KOI))
        xs, ys, ss = zip(*[screen(i, st[i]) for i in range(len(KOI))])
        score = 0.0
        for i in range(len(KOI)):
            for j in range(i + 1, len(KOI)):
                d = np.hypot(xs[i] - xs[j], ys[i] - ys[j])
                lim = (rad[i] * ss[i] + rad[j] * ss[j]) * 1.15
                score += float(np.sum(np.clip(1 - d / lim, 0, None) ** 2))
        if best is None or score < best[0]:
            best = (score, st.copy())
    print("best overlap score %.3f" % best[0])
    for k, v in zip(KOI, best[1]):
        print(f"  {k['name']:13s} start={v:.3f}")


def parse_frames(s):
    if ":" in s:
        a, b = s.split(":")
        return list(range(int(a), int(b)))
    return [int(x) for x in s.split(",")]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--size", choices=["full", "half"], default="full")
    ap.add_argument("--frames", default="0:720", help="a:b (poses a..b-1) or a comma list; frame 720 is the seam copy of 0")
    ap.add_argument("--shimmer", action="store_true", help="the background's highlights drift (variant, off by default)")
    ap.add_argument("--outdir", default=os.path.join(pb.HERE, "..", "work", "koi-swim"))
    ap.add_argument("--report", action="store_true")
    ap.add_argument("--timeline", help="write the events of the loop (json) to this path; renders nothing")
    ap.add_argument("--search", action="store_true", help="search start offsets, print them, render nothing")
    a = ap.parse_args()
    if a.search:
        search_starts()
        return
    if a.timeline:
        os.makedirs(os.path.dirname(os.path.abspath(a.timeline)), exist_ok=True)
        json.dump(timeline(), open(a.timeline, "w"), indent=1)
        return
    st = Stage(a.size, a.shimmer)
    if a.report:
        report(st)
        return
    os.makedirs(a.outdir, exist_ok=True)
    json.dump(kp.CAMERA, open(os.path.join(a.outdir, "camera.json"), "w"))
    os.makedirs(os.path.join(a.outdir, "passes"), exist_ok=True)
    json.dump(kp.CAMERA, open(os.path.join(a.outdir, "passes", "camera.json"), "w"))    # where clip.py looks for it
    fr = parse_frames(a.frames)
    t0 = time.time()
    for n, f in enumerate(fr):
        img, ids, n8, _ = st.frame(f)
        save_frame(a.outdir, f, img, ids, n8)
        if n % 20 == 0 or n == len(fr) - 1:
            print(f"frame {f} ({n+1}/{len(fr)})  {(time.time()-t0)/(n+1):.2f} s/frame (setup {st.setup_time:.1f}s)", flush=True)


if __name__ == "__main__":
    main()
