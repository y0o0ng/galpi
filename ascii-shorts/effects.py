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
from analyze import PW, PH, cover
from timeline import twinkle, smoothstep
from lights import Light, in_frame

TAU = 2 * np.pi
LUM = np.array([0.3, 0.5, 0.2], np.float32)
G = 4                                       # smooth fields are computed per 4x4 px block


def up(a):
    return np.repeat(np.repeat(a, G, 0), G, 1)


def radial(cx, cy, x, y):
    return np.hypot(x - cx, y - cy)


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
    """At sunset a sun (an orb light, lights.py) sinks toward the horizon at x, hidden below it,
    its halo falling half as strong on the sea; a glitter path runs down the sea under it."""

    def __init__(self, scene, cfg):
        super().__init__(scene, cfg)
        self.x = cfg.get("x", 0.68) * PW
        self.light = Light({"shape": "disc", "r": cfg.get("r", 0.035) * PW}, cfg.get("color", [1.0, 0.72, 0.3]),
                           scene.preset["light"], "orb")
        self.halo_clip = scene.sky_mask + (1 - scene.sky_mask) * 0.5

    def apply(self, f):
        s = f.dusk
        if s <= 0:
            return
        hz = self.S.horizon
        sy = hz - 8 - 200 * (1 - s)                     # at the deepest sunset it sits on the horizon
        self.light.draw(f, (self.x, sy), s, clip=f.sky, halo_clip=self.halo_clip)
        path = np.exp(-((f.x - self.x) / (40 + 0.5 * (f.y - hz).clip(0))) ** 2) * (1 - f.sky[..., 0])
        f.glint = f.glint + path * s * 1.3


class Ripple(Effect):
    """The sea moves: wave trains run toward the viewer, in perspective (rows packed near the
    horizon, wide and strong near the bottom). Each bends the sea plate a little (refraction)
    and lifts its crests. Every wave turns a whole number of times in the loop. Put it first:
    it redraws the raw plate before the day cycle grades it. Sets Frame.sea_lum, the moving
    sea's brightness, for Glitter."""

    def __init__(self, scene, cfg):
        super().__init__(scene, cfg)
        hz = scene.horizon
        self.y0 = hz + 1
        y, x = np.mgrid[self.y0:PH, 0:PW].astype(np.float32)
        d = y - hz
        # the sea you see: from the horizon down to where the layers in front turn solid
        seen = max(min([scene.ground(k) for k in scene.above] or [PH]) - hz, 40)
        self.p = np.clip(d / seen, 0, 1).astype(np.float32)[..., None]   # 0 at the horizon .. 1 at its near edge
        # ground distance ~ 1 / (rows below the horizon): spacing grows as d^2 toward the viewer
        near = cfg.get("spacing", 70.0)                                    # px between crests at the near edge
        k = TAU * (seen + 30) ** 2 / near
        self.z = (k / (d + 30)).astype(np.float32)
        self.x, self.y = x, y
        rng = np.random.default_rng(cfg.get("seed", 4))
        self.trains = [dict(kx=TAU * fx / PW, n=n, w=wt, ph=rng.random() * TAU)
                       for fx, n, wt in cfg.get("trains", [[1.5, 6, 1.0], [-2.5, 9, 0.6]])]
        self.amp = cfg.get("amp", 5.0)                                     # px of bend at the bottom
        self.lift = cfg.get("lift", 0.22)                                  # crest brightening at the bottom

    def apply(self, f):
        bx = np.zeros_like(self.z); by = np.zeros_like(self.z); crest = np.zeros_like(self.z)
        for tr in self.trains:
            # a crest runs toward the viewer: phase grows with ground distance, falls with time
            a = self.z * tr["w"] ** 0.5 + tr["kx"] * self.x + TAU * tr["n"] * f.t / f.T + tr["ph"]
            sa, ca = np.sin(a), np.cos(a)
            bx += tr["w"] * sa; by += tr["w"] * 0.4 * ca; crest += tr["w"] * sa
        p = self.p[..., 0]
        from animate import bilinear
        sea = bilinear(self.S.backdrop, self.y + by * self.amp * p, self.x + bx * self.amp * p)
        sea = sea * (1 + self.lift * p * np.clip(crest, -1, 1.5))[..., None]
        f.rgb[self.y0:] = f.rgb[self.y0:] * f.sky[self.y0:] + sea * (1 - f.sky[self.y0:])
        f.sea_lum = np.zeros((PH, PW), np.float32)
        f.sea_lum[self.y0:] = sea @ LUM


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
        bright = self.bright if f.sea_lum is None else np.clip((f.sea_lum - 0.55) / 0.35, 0, 1) * (1 - f.sky[..., 0])
        g = f.glint + bright * (1 - s) * 0.9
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
    [t0, t1, direction]; at dusk its windows glow and its headlight (lights.py) comes on."""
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
        win = (self.img[..., 2] > self.img[..., 0] + 0.05) & (lum > 0.45) & (ys > 0.2) & (ys < 0.6) & (self.a[..., 0] > 0.5)
        # as far as the layers are where it runs: the same haze as a layer pixel at that depth
        self.haze_w = scene.haze_at(self.line)
        sep = scene.sep
        if sep.get("gap"):
            from code_scene import gap_ring
            px = sep.get("gap_px", 8)
            padded = np.pad(self.a[..., 0], px)
            self.gap = gap_ring(padded, px) * sep["gap"]   # the sprite's ring, a margin wider than it
        # its windows light up at dusk: a warm surface light shaped like the glass, one per direction
        wc = cfg.get("window_color", [1.0, 0.78, 0.45])
        self.windows = {1: Light({"shape": "mask", "mask": win}, wc, scene.preset["light"], "surface"),
                        -1: Light({"shape": "mask", "mask": win[:, ::-1]}, wc, scene.preset["light"], "surface")}
        # headlight: an ellipse on the sprite, given in fractions of the sprite (facing right)
        hl = cfg.get("headlight")
        if hl:
            self.lamp = (hl["at"][0] * self.w, hl["at"][1] * self.h)
            self.lamp_light = Light({"shape": "ellipse", "rx": hl["rx"] * self.w, "ry": hl["ry"] * self.h},
                                    hl.get("color", [1.0, 0.85, 0.55]), scene.preset["light"])

    def apply(self, f):
        s = f.dusk
        for t0, t1, d in self.cfg["trips"]:
            if not t0 <= f.t <= t1:
                continue
            q = (f.t - t0) / (t1 - t0)
            u = smoothstep(0, 1, q) * 0.3 + q * 0.7
            x0 = int(-self.w + u * (PW + self.w)) if d > 0 else int(PW - u * (PW + self.w))
            img, a = (self.img, self.a) if d > 0 else (self.img[:, ::-1], self.a[:, ::-1])
            lit = img * f.mul
            if f.haze is not None:
                lit = lit + (f.haze - lit) * self.haze_w
            y0 = self.line - self.h
            xa, xb = max(x0, 0), min(x0 + self.w, PW)
            if xb <= xa:
                continue
            sl = slice(xa - x0, xb - x0)
            if hasattr(self, "gap"):
                g = self.gap if d > 0 else self.gap[:, ::-1]
                m = g.shape[0] - self.h >> 1
                gy0, gx0 = y0 - m, x0 - m
                ya, yb, gxa, gxb = max(gy0, 0), min(gy0 + g.shape[0], PH), max(gx0, 0), min(gx0 + g.shape[1], PW)
                f.rgb[ya:yb, gxa:gxb] *= 1 - g[ya - gy0:yb - gy0, gxa - gx0:gxb - gx0, None]
            f.rgb[y0:y0 + self.h, xa:xb] = f.rgb[y0:y0 + self.h, xa:xb] * (1 - a[:, sl]) + lit[:, sl] * a[:, sl]
            f.form[y0:y0 + self.h, xa:xb] = f.form[y0:y0 + self.h, xa:xb] * (1 - a[:, sl]) + img[:, sl] * a[:, sl]
            f.spark[y0:y0 + self.h, xa:xb] *= 1 - a[:, sl, 0]
            f.solid[y0:y0 + self.h, xa:xb] = np.maximum(f.solid[y0:y0 + self.h, xa:xb], a[:, sl, 0])
            if f.style is not None:
                from materials import STYLES
                f.style[y0:y0 + self.h, xa:xb] = np.where(a[:, sl, 0] > 0.5, STYLES.index(self.cfg.get("style", "object")),
                                                          f.style[y0:y0 + self.h, xa:xb])
            self.windows[d].draw(f, (x0, y0), float(smoothstep(0.1, 0.6, s)), glow=1 + s)
            if self.cfg.get("headlight"):
                lx = x0 + self.lamp[0] if d > 0 else x0 + self.w - 1 - self.lamp[0]
                self.lamp_light.draw(f, (lx, y0 + self.lamp[1]), float(smoothstep(0.2, 0.6, s)), glow=1 + s)


# ---------------------------------------------------------------- lights on the layers
class Signal(Effect):
    """Crossing lamps that blink in turn while something passes: lamps [[x, y], ...] and radius r
    as fractions of the frame width/height, active [[t0, t1], ...], rate blinks per second.
    Each window should start and end with the lamps off, so the loop stays exact."""
    stage = "over"

    def __init__(self, scene, cfg):
        super().__init__(scene, cfg)
        col = cfg.get("color", [1.0, 0.28, 0.1])
        self.lamps = [in_frame({"shape": "disc", "at": at, "r": cfg.get("r", 0.018)}) for at in cfg["lamps"]]
        self.light = Light(self.lamps[0][0], col, scene.preset["light"])

    def apply(self, f):
        on_since = next((f.t - t0 for t0, t1 in self.cfg["active"] if t0 <= f.t <= t1), None)
        if on_since is None:
            return
        beat = int(on_since * 2 * self.cfg.get("rate", 1.0))
        self.light.draw(f, self.lamps[beat % len(self.lamps)][1], 1.0, glow=1 + f.dusk)


class Panel(Effect):
    """A lit surface on a layer (a vending machine's front, a shop window): rect [x0, y0, x1, y1]
    as fractions of the frame. A surface light (lights.py) that keeps the layer's own picture,
    glowing by `base` in the day and fully as the light falls (Frame.dusk). flicker: a failing
    tube, a few short bursts of stutter in the loop and steady the rest of the time."""
    stage = "over"

    def __init__(self, scene, cfg):
        super().__init__(scene, cfg)
        shape, self.at = in_frame({"shape": "rect", "rect": cfg["rect"]})
        self.light = Light(shape, cfg.get("color"), scene.preset["light"], "surface")
        self.light.bake(scene.layer_rgb[cfg["layer"]], self.at)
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
        base = self.cfg.get("base", 0.15)
        g = (base + (1 - base) * f.dusk) * self.flicker(f.t)
        self.light.draw(f, self.at, g, glow=1 + f.dusk)


class Lamps(Effect):
    """The scene's own lights, found by lightmap.py (no positions by hand). groups: each light goes
    to the first group it matches, by kind ("lens"/"surface"), hue ("red"/"warm"/"cool"/"white")
    and "largest": n (the n largest that remain). A group's lights glow by base in the day and fully
    as the light falls (Frame.dusk); "blink": {"rate", "active"} makes them take turns, left to
    right, only within the active windows (each starting and ending off, so the loop holds);
    "flicker" is Panel's failing tube. Lenses are drawn as discs of their found size x "grow"; a
    surface keeps its shape and shows the night picture's own lit glass. Unmatched lights stay off."""
    stage = "over"

    def __init__(self, scene, cfg):
        super().__init__(scene, cfg)
        from lightmap import find, hue_of
        from scene import ROOT
        work = ROOT / "work" / scene.name
        found = find(scene, work)
        night = np.asarray(cover(Image.open(work / "night.png").convert("RGB"), PW, PH), np.float32) / 255
        looks = scene.preset["light"]
        self.groups, left = [], list(found)
        for g in cfg["groups"]:
            pick = [L for L in left if L["kind"] == g.get("kind", L["kind"]) and hue_of(L["color"]) == g.get("hue", hue_of(L["color"]))]
            if "largest" in g:
                pick = sorted(pick, key=lambda L: -L["px"])[:g["largest"]]
            left = [L for L in left if L not in pick]
            drawn = []
            for L in sorted(pick, key=lambda L: L["x"]):
                if L["kind"] == "lens":
                    col = np.array(L["color"]); col = col / max(col.max(), 1e-6)
                    lt = Light({"shape": "disc", "r": (L["w"] + L["h"]) / 4 * g.get("grow", 1.0)}, col, looks)
                    drawn.append((lt, (L["x"], L["y"])))
                else:
                    lt = Light({"shape": "mask", "mask": np.array(L["mask"])}, None, looks, "surface")
                    lt.bake(night, (L["x0"], L["y0"]))
                    drawn.append((lt, (L["x0"], L["y0"])))
            self.groups.append((g, drawn, self.bursts(g.get("flicker"), scene.T)))
        print(f"lamps: {[len(d) for _, d, _ in self.groups]} lights per group, {len(left)} left off")

    @staticmethod
    def bursts(fl, T):
        out = []
        if fl:
            rng = np.random.default_rng(fl.get("seed", 2))
            n = fl.get("bursts", 4)
            for t0 in (np.arange(n) + rng.uniform(0.15, 0.7, n)) * T / n:
                dur = rng.uniform(0.3, 0.7)
                out.append((t0, dur, rng.random(int(dur * 15) + 1)))
        return out

    @staticmethod
    def flicker(bursts, t):
        for t0, dur, steps in bursts:
            if t0 <= t < t0 + dur:
                v = steps[int((t - t0) * 15)]
                return 0.0 if v < 0.45 else (0.35 if v < 0.6 else 1.0)
        return 1.0

    def apply(self, f):
        for g, drawn, bursts in self.groups:
            if not drawn:
                continue
            bl = g.get("blink")
            if bl:
                on_since = next((f.t - t0 for t0, t1 in bl["active"] if t0 <= f.t <= t1), None)
                if on_since is None:
                    continue
                beat = int(on_since * 2 * bl.get("rate", 1.0))
                lt, at = drawn[beat % len(drawn)]
                lt.draw(f, at, 1.0, glow=1 + f.dusk)
                continue
            base = g.get("base", 0.0)
            s = (base + (1 - base) * f.dusk) * self.flicker(bursts, f.t)
            for lt, at in drawn:
                lt.draw(f, at, s, glow=1 + f.dusk)


EFFECTS = {"daycycle": DayCycle, "sun": Sun, "glitter": Glitter, "night_sky": NightSky, "stars": Stars,
           "meteors": Meteors, "aurora": Aurora, "pass": Pass,
           "signal": Signal, "panel": Panel, "ripple": Ripple, "lamps": Lamps}
