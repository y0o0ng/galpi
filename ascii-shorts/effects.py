"""Effects for code scenes: each one adds a piece of the scene's life to the picture at time t.

A scene lists its effects in scenes/<name>.json; code_scene.py runs them in order on a shared
frame context (Frame). Every motion is periodic over the loop length T, so the loop is exact.

Stages:
  backdrop  paints or grades what is behind every full-frame layer (sky, sea)
  sprite    draws a moving image between two layers (its "behind" layer covers it)
  grade     how full-frame layers above the backdrop are lit (sets Frame.mul / Frame.add)
  over      lights on the layers themselves (a signal lamp, a lit window), drawn after them
"""
import numpy as np
from PIL import Image
from analyze import PW, PH
from timeline import twinkle, smoothstep

TAU = 2 * np.pi
LUM = np.array([0.3, 0.5, 0.2], np.float32)
G = 4                                       # smooth fields are computed per 4x4 px block


def up(a):
    return np.repeat(np.repeat(a, G, 0), G, 1)


def radial(cx, cy, x, y):
    return np.hypot(x - cx, y - cy)


def highlight(f, x, y, r, power=1.0, cell=(8, 12)):
    """A white gleam toward the upper left of a light, like the shine on a lamp's glass. It is
    snapped to one glyph cell's center (cell = the scene layer's glyph cell, px) so that exactly
    that cell reads it as a sparkle, and is pure white there so the glyph comes out white."""
    cw, ch = cell
    hx = int((x - 0.3 * r) // cw) * cw + cw // 2
    hy = int((y - 0.3 * r) // ch) * ch + ch // 2
    if not (2 <= hx < PW - 2 and 2 <= hy < PH - 2):
        return
    f.rgb[hy - 2:hy + 3, hx - 2:hx + 3] = 2.0 * power
    f.spark[hy, hx] = max(f.spark[hy, hx], 1.5 * power)


class Effect:
    stage = "backdrop"

    def __init__(self, scene, cfg):
        self.S, self.cfg = scene, cfg


# ---------------------------------------------------------------- day and sunset
class DayCycle(Effect):
    """Day -> sunset -> day over the loop (sunset at mid-loop). Sky turns to an orange-to-violet
    gradient that keeps the clouds' shading, the sea darkens to a warm violet, and the layers
    above are warmed and dimmed. Sets Frame.dusk (0 day .. 1 sunset) for the other effects."""

    def __init__(self, scene, cfg):
        super().__init__(scene, cfg)
        hz = scene.horizon
        yy = np.arange(PH, dtype=np.float32)[:, None, None]
        v = np.clip((hz - yy) / hz, 0, 1)
        self.grad = (np.array([1.0, 0.5, 0.22], np.float32) * (1 - v) ** 1.5
                     + np.array([0.22, 0.16, 0.42], np.float32) * (1 - (1 - v) ** 1.5))

    def apply(self, f):
        s = float(smoothstep(0.15, 0.85, (1 - np.cos(TAU * f.t / f.T)) / 2))
        f.dusk = s
        if s <= 0:
            return
        base = f.rgb
        lum = (base @ LUM)[..., None]
        sky = base * (1 - s) + self.grad * (0.45 + 0.9 * lum) * s
        sea = base * ((1 - s) + s * np.array([0.7, 0.45, 0.5], np.float32))
        f.rgb = f.sky * sky + (1 - f.sky) * sea
        # the glyph range is set on the day picture, so dusk dims only as far as the glyphs stay full
        f.mul = f.mul * ((1 - s) + s * np.array([1.05, 0.72, 0.6], np.float32) * self.cfg.get("dim", 0.95))


class Sun(Effect):
    """At sunset a sun sinks toward the horizon at x, with a glitter path down the sea."""

    def __init__(self, scene, cfg):
        super().__init__(scene, cfg)
        self.x = cfg.get("x", 0.68) * PW

    def apply(self, f):
        s = f.dusk
        if s <= 0:
            return
        hz = self.S.horizon
        sy = hz - 40 - 160 * (1 - s)
        r = radial(self.x, sy, f.x, f.y)
        f.rgb = f.rgb + (s * (np.exp(-(r / 26) ** 2) * 2.6 + np.exp(-r / 160) * 0.35))[..., None] \
            * np.array([1.0, 0.62, 0.28], np.float32) * f.sky
        path = np.exp(-((f.x - self.x) / (40 + 0.5 * (f.y - hz).clip(0))) ** 2) * (1 - f.sky[..., 0])
        f.glint = f.glint + path * s * 1.3


class Glitter(Effect):
    """The sea's own bright ripples twinkle in the day; Sun adds its path at dusk. Glints become
    sparkle glyphs and add light in the hour's color."""

    def __init__(self, scene, cfg):
        super().__init__(scene, cfg)
        rng = np.random.default_rng(5)
        rows, cols = PH // 12 + 1, PW // 8 + 1
        cy, cx = np.mgrid[0:PH, 0:PW]
        self.k = rng.integers(10, 40, (rows, cols))[cy // 12, cx // 8]
        self.ph = (rng.random((rows, cols)) * TAU)[cy // 12, cx // 8]
        self.bright = np.clip((scene.backdrop @ LUM - 0.55) / 0.35, 0, 1) * (1 - scene.sky_mask[..., 0])

    def apply(self, f):
        s = f.dusk
        g = f.glint + self.bright * (1 - s) * 0.9
        spark = g * (0.25 + 1.3 * twinkle(f.t, f.T, self.k, self.ph, 1.0))
        f.spark = np.maximum(f.spark, spark)
        col = np.array([1, 1, 1], np.float32) * (1 - s) + np.array([1.0, 0.65, 0.3], np.float32) * s
        f.rgb = f.rgb + (spark * 0.6)[..., None] * col


# ---------------------------------------------------------------- night sky
class NightSky(Effect):
    """A dark night gradient behind everything (for scenes with no sky plate)."""

    def apply(self, f):
        v = np.linspace(0, 1, PH, dtype=np.float32)[:, None, None]
        f.rgb = f.rgb + np.array([0.008, 0.012, 0.035], np.float32) * (1 - v) + np.array([0.03, 0.06, 0.09], np.float32) * v
        f.mul = f.mul * self.cfg.get("land", 0.34)


class Stars(Effect):
    """Stars on glyph-cell centres (so a cell's center sample lands on them), each twinkling."""

    def __init__(self, scene, cfg):
        super().__init__(scene, cfg)
        rng = np.random.default_rng(3)
        n = cfg.get("count", 420)
        cx = rng.integers(0, PW // 8, n) * 8 + 4
        cy = rng.integers(0, int(PH * cfg.get("top", 0.55)) // 12, n) * 12 + 6
        keep = scene.cover[cy, cx] < 0.5
        self.x, self.y = cx[keep], cy[keep]
        m = keep.sum()
        self.b = 0.25 + rng.random(m) ** 3 * 1.2
        self.k, self.ph = rng.integers(8, 30, m), rng.random(m) * TAU

    def apply(self, f):
        tw = self.b * (0.55 + 0.9 * twinkle(f.t, f.T, self.k, self.ph, 1.0) ** 0.5)
        star = np.array([0.85, 0.9, 1.0], np.float32)
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                f.rgb[self.y + dy, self.x + dx] += (tw * (1.0 if dx == dy == 0 else 0.45))[:, None] * star
        f.spark[self.y, self.x] = np.maximum(f.spark[self.y, self.x], tw)


class Meteors(Effect):
    """Shooting stars: [t0, x, y, dx, dy] each, a head with a fading tail over 0.8 s."""

    def apply(self, f):
        for t0, x, y, dx, dy in self.cfg["paths"]:
            u = (f.t - t0) / 0.8
            if not 0 <= u <= 1:
                continue
            for k in range(40):
                v = u - k * 0.006
                if v < 0:
                    break
                px, py = int((x + dx * v) * PW), int((y + dy * v) * PH)
                if 1 <= px < PW - 1 and 1 <= py < PH - 1:
                    e = (1 - k / 40) ** 2 * 2.2 * np.sin(np.pi * u) ** 0.5
                    f.rgb[py - 1:py + 2, px - 1:px + 2] += e * np.array([0.9, 0.95, 1.0], np.float32)
                    f.spark[py, px] = max(f.spark[py, px], e)


class Aurora(Effect):
    """Aurora ribbons: each sweeps across the sky with a bright lower edge, rays rising from it,
    green turning violet with height, fading in and out in patches along its length. The snow
    and land above catch its light (Frame.add)."""

    def __init__(self, scene, cfg):
        super().__init__(scene, cfg)
        rng = np.random.default_rng(cfg.get("seed", 3))
        self.ribbons = [dict(r, ph=rng.random(8) * TAU) for r in cfg["ribbons"]]
        gy, gx = np.mgrid[0:PH // G, 0:PW // G].astype(np.float32)
        self.gy, self.gx = (gy + 0.5) * G, (gx + 0.5) * G

    def apply(self, f):
        x, y = self.gx, self.gy
        u = x / PW
        out = np.zeros(x.shape + (3,), np.float32)
        green, violet = np.array([0.15, 1.0, 0.5], np.float32), np.array([0.55, 0.2, 0.85], np.float32)
        w_ = TAU * f.t / f.T
        for c in self.ribbons:
            p = c["ph"]
            yb = PH * (c["base"] + c["tilt"] * (u - 0.5)) + c["a1"] * np.sin(TAU * c["f1"] * u + c["n1"] * w_ + p[0]) \
                + c["a2"] * np.sin(TAU * c["f2"] * u - c["n2"] * w_ + p[1])
            d = yb - y                                    # height above the ribbon's lower edge
            env = np.clip(0.55 + 0.6 * np.sin(TAU * 1.1 * u + w_ + p[2]) + 0.35 * np.sin(TAU * 2.6 * u - 2 * w_ + p[3]), 0, 1.3)
            H = c["H"] * (0.6 + 0.5 * env)
            vert = np.where(d >= 0, (1 - np.exp(-d / 6.0)) * np.exp(-d / H) * 1.25 + 0.5 * np.exp(-d / 12.0), np.exp(d / 7.0) * 0.5)
            wav = (np.sin(TAU * 37 * u + c["nr"] * w_ + p[4]) + 0.7 * np.sin(TAU * 61 * u - (c["nr"] + 1) * w_ + p[5])
                   + 0.5 * np.sin(TAU * 13 * u + 2 * w_ + p[6]))
            rays = 0.4 + 0.6 * np.clip(0.5 + wav / 4.4, 0, 1) ** 2
            breath = 0.75 + 0.25 * np.sin(c["m"] * w_ + p[7])
            w = np.clip(d / (1.5 * H), 0, 1)[..., None]
            out += (vert * rays * env * breath * c["b"])[..., None] * (green * (1 - w) + violet * w * 0.8)
        f.rgb = f.rgb + up(out) * 0.9
        f.add = f.add + out.reshape(-1, 3).mean(0) * self.cfg.get("reflect", 1.6)


# ---------------------------------------------------------------- moving images
class Pass(Effect):
    """An image (a tram, a boat) crosses the frame on a line found in the layer that covers it:
    its bottom sits where that layer turns solid in the middle of the frame (CodeScene.ground). trips:
    [t0, t1, direction]; at dusk its windows glow and its headlight is on."""
    stage = "sprite"

    def __init__(self, scene, cfg):
        super().__init__(scene, cfg)
        im = scene.images[cfg["image"]]
        im = im.crop(im.getchannel("A").point(lambda q: 255 if q > 8 else 0).getbbox())
        s = cfg.get("width", 1.05) * PW / im.width
        im = im.resize((round(im.width * s), round(im.height * s)), Image.LANCZOS)
        a = np.asarray(im, np.float32) / 255
        self.img, self.a = a[..., :3], a[..., 3:4]
        self.h, self.w = self.a.shape[:2]
        self.line = scene.ground(cfg["behind"]) + int(cfg.get("sink", 0.07) * self.h)
        lum = self.img @ LUM
        ys = np.arange(self.h)[:, None] / self.h
        self.win = ((self.img[..., 2] > self.img[..., 0] + 0.05) & (lum > 0.45) & (ys > 0.2) & (ys < 0.6))[..., None].astype(np.float32)
        cols = np.nonzero(self.a[int(self.h * 0.72), :, 0] > 0.5)[0]
        self.lamp = (int(self.h * 0.72), int(cols.max()) - 6)

    def apply(self, f):
        s = f.dusk
        for t0, t1, d in self.cfg["trips"]:
            if not t0 <= f.t <= t1:
                continue
            q = (f.t - t0) / (t1 - t0)
            u = smoothstep(0, 1, q) * 0.3 + q * 0.7
            x0 = int(-self.w + u * (PW + self.w)) if d > 0 else int(PW - u * (PW + self.w))
            img, a, win = (self.img, self.a, self.win) if d > 0 else (self.img[:, ::-1], self.a[:, ::-1], self.win[:, ::-1])
            lit = img * f.mul + win * s * np.array([1.4, 0.95, 0.5], np.float32)
            y0 = self.line - self.h
            xa, xb = max(x0, 0), min(x0 + self.w, PW)
            if xb <= xa:
                continue
            sl = slice(xa - x0, xb - x0)
            f.rgb[y0:y0 + self.h, xa:xb] = f.rgb[y0:y0 + self.h, xa:xb] * (1 - a[:, sl]) + lit[:, sl] * a[:, sl]
            f.spark[y0:y0 + self.h, xa:xb] *= 1 - a[:, sl, 0]
            ly = self.lamp[0] + y0
            lx = x0 + self.lamp[1] if d > 0 else x0 + self.w - 1 - self.lamp[1]
            r = radial(lx, ly, f.x, f.y)
            f.rgb = f.rgb + (s * (np.exp(-(r / 9) ** 2) * 3.0 + np.exp(-r / 60) * 0.3))[..., None] * np.array([1.0, 0.85, 0.55], np.float32)
            if s > 0.3 and 0 <= ly < PH and 0 <= lx < PW:
                highlight(f, lx, ly, 18, min(1.0, (s - 0.3) / 0.4))


# ---------------------------------------------------------------- lights on the layers
class Signal(Effect):
    """Crossing lamps that blink in turn while something passes: lamps [[x, y], ...] and radius r
    as fractions of the frame width/height, active [[t0, t1], ...], rate blinks per second.
    Each window should start and end with the lamps off, so the loop stays exact."""
    stage = "over"

    def __init__(self, scene, cfg):
        super().__init__(scene, cfg)
        self.lamps = [(x * PW, y * PH) for x, y in cfg["lamps"]]
        self.r = cfg.get("r", 0.018) * PW
        self.col = np.array(cfg.get("color", [1.0, 0.18, 0.08]), np.float32)

    def apply(self, f):
        on_since = next((f.t - t0 for t0, t1 in self.cfg["active"] if t0 <= f.t <= t1), None)
        if on_since is None:
            return
        beat = int(on_since * 2 * self.cfg.get("rate", 1.0))
        for i, (x, y) in enumerate(self.lamps):
            if beat % len(self.lamps) != i:
                continue
            r = radial(x, y, f.x, f.y)
            face = np.clip(1.2 - r / self.r, 0, 1) ** 0.5
            f.rgb = f.rgb * (1 - face[..., None] * 0.6) + (face * 2.4 + np.exp(-r / (3 * self.r)) * (0.5 + 0.4 * f.dusk))[..., None] * self.col
            highlight(f, x, y, self.r)


class Panel(Effect):
    """A lit panel on a layer (a vending machine's front, a shop window): rect [x0, y0, x1, y1] as
    fractions of the frame. It keeps its own light while the scene darkens and spills a soft
    glow around it, stronger as the light falls (Frame.dusk); base is how much it glows by day."""
    stage = "over"

    def __init__(self, scene, cfg):
        super().__init__(scene, cfg)
        x0, y0, x1, y1 = cfg["rect"]
        x0, x1, y0, y1 = x0 * PW, x1 * PW, y0 * PH, y1 * PH
        self.src = scene.layer_rgb[cfg["layer"]]
        # inside: 1; outside: distance to the rectangle, for the spill
        dx = np.maximum(np.maximum(x0 - scene.px, scene.px - x1), 0)
        dy = np.maximum(np.maximum(y0 - scene.py, scene.py - y1), 0)
        d = np.hypot(dx, dy)
        self.inside = np.clip(1 - d / 3, 0, 1)[..., None]
        self.spill = np.exp(-d / (cfg.get("spill", 0.08) * PW))[..., None] * (1 - self.inside)
        self.col = np.array(cfg.get("color", [0.85, 0.95, 1.0]), np.float32)
        # a failing tube: a few short bursts of stutter in the loop, steady the rest of the time
        fl = cfg.get("flicker")
        self.bursts = []
        if fl:
            rng = np.random.default_rng(fl.get("seed", 2))
            n, T = fl.get("bursts", 4), scene.T
            starts = (np.arange(n) + rng.uniform(0.15, 0.7, n)) * T / n
            for t0 in starts:
                dur = rng.uniform(0.3, 0.7)
                steps = rng.random(int(dur * 15) + 1)             # 15 states a second
                self.bursts.append((t0, dur, steps))

    def flicker(self, t):
        for t0, dur, steps in self.bursts:
            if t0 <= t < t0 + dur:
                v = steps[int((t - t0) * 15)]
                return 0.0 if v < 0.45 else (0.35 if v < 0.6 else 1.0)  # off, dim, or back on
        return 1.0

    def apply(self, f):
        g = (self.cfg.get("base", 0.15) + (1 - self.cfg.get("base", 0.15)) * f.dusk) * self.flicker(f.t)
        lit = self.src * (0.85 + 0.25 * g)            # its own picture, so the goods inside stay readable
        f.rgb = f.rgb * (1 - self.inside * g) + lit * self.inside * g + self.spill * self.col * 0.3 * g


EFFECTS = {"daycycle": DayCycle, "sun": Sun, "glitter": Glitter, "night_sky": NightSky, "stars": Stars,
           "meteors": Meteors, "aurora": Aurora, "pass": Pass,
           "signal": Signal, "panel": Panel}
