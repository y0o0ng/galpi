"""Cherry petals for a looping scene: a wind made of gusts, petals that fall through it, the trace a foot leaves, and petals that
come to rest on a person. All of it is a function of the time t alone and periodic in `period` seconds (t = period is t = 0).

    wind = Wind(gusts=[(0.0, 0.8), (5.0, 0.6)], period=24.0)   # each gust lives from at-1 to at+2 s (wrapped round the seam)
    wind.speed(t)           px/s along +x; wind.travel(t0, t1)  px carried between two times (exact integral)
    wind.envelope(t)        0..1, how much of a gust is blowing (a smoothed max)

    pf = PetalField(spawn_xy, wind, n=150, seed=7)    # spawn_xy: (n, 2) array of places inside the canopy, where petals let go
    pf.sprites(t)           list of dicts: x, y, size, angle, squash, alpha, depth (0.8 far .. 1.45 near), kind 'fall'

    kicks = Kicks(events)   # events [(t, x, y_ground, scale, seed)] one per foot leaving the ground
    kicks.sprites(t)        4 or 5 separate petals thrown up behind the toe, scattering up to 0.55 m back, 0.25 m high, 0.8 s, kind 'kick'

    land = Landing(...)     # see the class: petals that come to a person's shoulder, stay, and drop off when they walk away

    draw(plate, sprites, colour_of)   composites sprites (soft petal ellipses) into the float RGB plate in place

A petal falls from where it let go to the ground row of its own depth in its lifetime T = 24 / m s (m whole, T of 4 to 12 s), so
each lifetime fits the loop a whole number of times; it is carried sideways by the wind it meets (travel x depth), flutters
(whole cycles per loop), tumbles (squash = |cos|) and is faded in at the canopy and out on the carpet (pink on pink). Petals of kind
'gust' show only while a gust blows. The colour of a petal comes from the scene (colour_of(sprite) -> rgb), because it takes the
light of the place it is in.
"""
import math

import numpy as np

GUST_BEFORE, GUST_AFTER = 1.0, 2.0     # a gust blows from at - 1 s to at + 2 s
GUST_SPEED = 260.0                      # px/s of wind at strength 1 (at depth 1)
BASE_DRIFT = 14.0                       # px/s, the breeze between gusts
PETAL_PX = 16.0                         # a petal drawn 8 cm wide at 183 px/m is 15 px: 2 cells


def _smooth(u):
    u = np.clip(u, 0.0, 1.0)
    return u * u * (3 - 2 * u)


class Wind:
    def __init__(self, gusts, period=24.0, base=BASE_DRIFT, speed=GUST_SPEED):
        self.gusts, self.period, self.base, self.v = list(gusts), float(period), base, speed
        self.dur = GUST_BEFORE + GUST_AFTER

    def _u(self, t, at):
        """Position inside the gust of `at` (0..1 while it blows, > 1 after it) for the copy of it nearest before t, wrapped round the loop."""
        g0 = (at - GUST_BEFORE) % self.period
        return ((t - g0) % self.period) / self.dur

    def speed(self, t):
        v = self.base
        for at, s in self.gusts:
            u = self._u(t, at)
            if u <= 1.0:
                v += s * self.v * math.sin(math.pi * u) ** 2
        return v

    def envelope(self, t):
        e = 0.0
        for at, s in self.gusts:
            u = self._u(t, at)
            if u <= 1.0:
                e = max(e, s * math.sin(math.pi * u) ** 2)
        return min(1.0, e)

    def _cum(self, t):
        """Wind carried by all gusts from the beginning of time up to t, measured so that differences are exact for any t
        (every finished copy of a gust has carried s * v * dur / 2; the one in progress carries its integral so far)."""
        tot = 0.0
        for at, s in self.gusts:
            g0 = (at - GUST_BEFORE) % self.period
            q = (t - g0) / self.period
            n = math.floor(q)
            u = min(((t - g0) % self.period) / self.dur, 1.0)
            tot += s * self.v * self.dur * (0.5 * n + u / 2 - math.sin(2 * math.pi * u) / (4 * math.pi))
        return tot

    def travel(self, t0, t1):
        return self.base * (t1 - t0) + self._cum(t1) - self._cum(t0)


class PetalField:
    def __init__(self, spawn_xy, wind, n=150, seed=7, period=24.0, ground=(1110.0, 1300.0), gust_fraction=0.45):
        rng = np.random.default_rng(seed)
        self.wind, self.period, self.spawn = wind, period, np.asarray(spawn_xy, float)
        self.n = n
        m = rng.choice([2, 3, 4, 6], size=n, p=[0.1, 0.3, 0.35, 0.25])        # lifetimes 12, 8, 6, 4 s
        self.m, self.T = m, period / m
        self.phase = rng.uniform(0, 1, n) * self.T
        self.depth = rng.uniform(0.8, 1.45, n)
        self.yg = 895.0 + 274.5 * self.depth + rng.uniform(-6, 6, n)          # ground row of this depth (frame rows)
        self.pick = rng.integers(0, len(self.spawn), (n, 6))                  # a spawn place per lifetime (index mod m)
        self.kind = np.where(rng.uniform(size=n) < gust_fraction, "gust", "fall")
        self.flut_k = rng.choice([24, 36, 48], n)                             # whole flutter cycles per loop
        self.flut_a = rng.uniform(5, 14, n)
        self.flut_ph = rng.uniform(0, 2 * np.pi, n)
        self.spin_k = rng.choice([-24, -12, 12, 24, 36], n)
        self.spin_ph = rng.uniform(0, 2 * np.pi, n)
        self.tint = rng.uniform(0.93, 1.0, n)

    def sprites(self, t):
        out = []
        env = self.wind.envelope(t)
        gate = float(_smooth(env * 2.2))
        for i in range(self.n):
            T = self.T[i]
            a = (t - self.phase[i]) % T
            k = int(math.floor((t - self.phase[i]) / T)) % self.m[i]
            xs, ys = self.spawn[self.pick[i, k]]
            ys = ys - 20.0
            u = a / T
            al = float(_smooth(a / 0.6) * (1.0 - _smooth((a - (T - 0.9)) / 0.9)))
            if self.kind[i] == "gust":
                al *= gate
            if al <= 0.01:
                continue
            d = self.depth[i]
            x = xs + self.wind.travel(t - a, t) * d + self.flut_a[i] * d * math.sin(2 * math.pi * self.flut_k[i] * t / self.period + self.flut_ph[i])
            y = ys + (self.yg[i] - ys) * u + 4.0 * d * math.sin(2 * math.pi * 2 * self.flut_k[i] * t / self.period + self.flut_ph[i])
            ang = 2 * math.pi * self.spin_k[i] * t / self.period + self.spin_ph[i]
            sq = 0.35 + 0.65 * abs(math.cos(0.5 * ang + 1.1 * self.spin_ph[i]))
            out.append(dict(x=x, y=y, size=PETAL_PX * d, angle=ang, squash=sq, alpha=al, depth=d, kind="fall", tint=self.tint[i]))
        return out


class Kicks:
    """The trace of a step. events: [(t, x, y_ground, scale, seed)] at the instant a foot leaves the ground, x = the toe's screen x,
    scale = px per metre / 183. Per kick 4 or 5 separate petals leave the ground at the toe and scatter: each one has its own slot
    (a stratified set, shuffled) of throw distance back (+x, 0.1..0.55 m), height (0.09..0.25 m), place across the ground (0.03..0.09 m to one side or the other, neighbours on opposite sides)
    and start (0..0.15 s), so two never share a path and they land apart. They come to rest with no speed left, lie a moment and fade
    (DUR s in all). A petal is 0.85 x a falling one. They are the carpet's own colour a little brighter."""
    DUR = 0.8
    FLIGHT = 0.6                                                            # s in the air (DUR - FLIGHT: lying on the carpet, fading)

    def __init__(self, events, period=24.0):
        self.ev, self.period = list(events), period
        self._p = []
        for (t, x, yg, sc, seed) in self.ev:
            rng = np.random.default_rng(int(seed))
            n = int(rng.integers(4, 6))

            def slots(lo, hi):                                              # n values, one in each n-th of [lo, hi], in a random order
                return rng.permutation(lo + (np.arange(n) + rng.uniform(0.15, 0.85, n)) / n * (hi - lo))
            reach = slots(0.10, 0.55)
            side = np.where(np.argsort(np.argsort(reach)) % 2 == 0, 1.0, -1.0) * rng.choice([-1.0, 1.0])   # neighbours in reach are on opposite sides
            self._p.append(dict(dx=np.full(n, rng.uniform(-0.03, 0.05) * 183 * sc), dy=side * rng.uniform(0.03, 0.09, n) * 183 * sc,
                                reach=reach * 183 * sc, h=slots(0.36, 1.0) * 0.25 * 183 * sc,
                                ang=rng.uniform(0, 6.28, n), spin=rng.uniform(-9, 9, n), sq=rng.uniform(0.5, 1.0, n), sc=sc,
                                late=slots(0.0, 0.15)))

    def sprites(self, t):
        out = []
        for (te, x, yg, sc, seed), p in zip(self.ev, self._p):
            a = (t - te) % self.period
            if a > self.DUR:
                continue
            for j in range(len(p["dx"])):
                q = a - p["late"][j]
                if q <= 0:
                    continue
                s = min(q / self.FLIGHT, 1.0)                               # 0..1 in the air, then it lies on the carpet
                up = 4 * s * (1 - s)                                        # a parabola: up and down
                x_ = x + p["dx"][j] + p["reach"][j] * (1 - (1 - s) ** 2)    # fast at first, no speed left when it lands
                y_ = yg + p["dy"][j] - p["h"][j] * up
                lie = max(0.0, (q - self.FLIGHT) / (self.DUR - self.FLIGHT - 0.02))
                al = float(_smooth(q / 0.08) * (1.0 - _smooth(lie)))
                out.append(dict(x=x_, y=y_, size=PETAL_PX * sc * 0.85, angle=p["ang"][j] + p["spin"][j] * s, squash=p["sq"][j], alpha=al,
                                depth=sc, kind="kick", tint=1.0, lift=up))
        return out


class Landing:
    """Petals that come to rest on a person's shoulder. `anchor(t)` gives the shoulder's screen position (or None when the person is
    not there). Petal j falls from (anchor + (dx0, -height)) at `at - fall` and lands at `at`, stays on the shoulder (moving with it)
    until `leave`, then slides off and drops `drop` px in 1 s while fading. kind 'land'."""
    def __init__(self, at, n, leave, anchor, fall=1.5, height=330.0, drop=60.0, seed=3, scale=1.0, wind=None):
        rng = np.random.default_rng(seed)
        self.at, self.n, self.leave, self.anchor, self.fall = at, n, leave, anchor, fall
        self.h, self.drop, self.sc, self.wind = height * scale, drop * scale, scale, wind
        self.off = [(rng.uniform(-0.05, 0.07) * 183 * scale, rng.uniform(-0.04, 0.03) * 183 * scale) for _ in range(n)]   # where on the shoulder
        self.late = rng.uniform(0.0, 0.5, n)
        self.dx0 = rng.uniform(-30, 60, n) * scale
        self.ang = rng.uniform(0, 6.28, n)
        self.sq = rng.uniform(0.55, 0.9, n)

    def sprites(self, t):
        out = []
        for j in range(self.n):
            t_land = self.at + self.late[j]
            t0 = t_land - self.fall
            if t < t0 or t > self.leave + 1.0:
                continue
            if t < t_land:
                s = (t - t0) / self.fall
                a = self.anchor(t_land)
                if a is None:
                    continue
                x = a[0] + self.off[j][0] + self.dx0[j] * (1 - s) + 10 * math.sin(7 * s + j)
                y = a[1] + self.off[j][1] - self.h * (1 - s)
                al = float(_smooth(s / 0.25))
                ang = self.ang[j] + 5 * s
            else:
                a = self.anchor(min(t, self.leave))
                if a is None:
                    continue
                x, y = a[0] + self.off[j][0], a[1] + self.off[j][1]
                al, ang = 1.0, self.ang[j] + 5
                if t > self.leave:
                    q = _smooth(t - self.leave)
                    y += self.drop * q
                    x += 18 * q * self.sc
                    al = 1.0 - q
            out.append(dict(x=x, y=y, size=PETAL_PX * 1.1 * self.sc, angle=ang, squash=self.sq[j], alpha=al, depth=self.sc, kind="land", tint=1.0))
        return out


_SPRITE = {}


def _petal_mask(size, angle, squash, sub=1):
    """Alpha (n, n) 0..1 of one petal: a teardrop, long axis along `angle`, width x squash, soft edge; centred on the middle of the patch."""
    r = int(size * 0.62) + 2
    ys, xs = np.mgrid[-r:r + 1, -r:r + 1].astype(np.float32)
    return xs, ys, r


def draw(plate, sprites, colour_of, cover=None, cover_below=1.0, ids=None, id_value=3):
    """Composite petal sprites into plate (float32 (h, w, 3), 0..1) in place. colour_of(sprite) -> rgb tuple 0..1. cover (h, w) 0..1
    ids (uint8 (h, w), optional): the object-id pass, where a petal (alpha > 0.55) is written as id_value, so the ASCII look draws it with
    its own glyphs (a petal on the carpet is the same pink as the carpet and would be lost). cover hides the part behind things in front; it is applied only to sprites of depth < cover_below (1.0: those farther than the walkers' line)."""
    H, W = plate.shape[:2]
    for sp in sprites:
        L = sp["size"] * 0.5                      # half length
        r = int(L * 1.25) + 3
        cx, cy = sp["x"], sp["y"]
        x0, y0 = int(math.floor(cx)) - r, int(math.floor(cy)) - r
        x1, y1 = x0 + 2 * r + 1, y0 + 2 * r + 1
        if x1 <= 0 or y1 <= 0 or x0 >= W or y0 >= H or sp["alpha"] <= 0.01:
            continue
        ys, xs = np.mgrid[y0:y1, x0:x1].astype(np.float32)
        dx, dy = xs - cx, ys - cy
        c, s = math.cos(sp["angle"]), math.sin(sp["angle"])
        u = (dx * c + dy * s) / L                 # along the petal -1..1
        v = (-dx * s + dy * c) / (L * 0.62 * sp["squash"] + 0.5)
        # teardrop: fatter toward u = +0.2, pointed at u = -1, a notch at u = +1 (the cherry petal's cleft, barely visible)
        wid = np.clip(1.0 - u * u, 0, 1) ** 0.6 * (1.0 + 0.25 * u)
        d = np.abs(v) - wid
        a = np.clip(0.5 - d * (L * 0.62 * sp["squash"] + 0.5), 0, 1) * (np.abs(u) < 1.15)
        a = a * sp["alpha"]
        sx0, sy0 = max(0, -x0), max(0, -y0)
        ex, ey = min(x1, W) - x0, min(y1, H) - y0
        a = a[sy0:ey, sx0:ex]
        if cover is not None and sp["depth"] < cover_below:
            a = a * (1 - cover[y0 + sy0:y0 + ey, x0 + sx0:x0 + ex])
        sl = (slice(y0 + sy0, y0 + ey), slice(x0 + sx0, x0 + ex))
        col = np.asarray(colour_of(sp), np.float32)
        plate[sl] = plate[sl] * (1 - a[..., None]) + col * a[..., None]
        if ids is not None:
            ids[sl][a > 0.55] = id_value
