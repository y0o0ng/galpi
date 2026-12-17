"""Reusable water parts for a picture of a pond (or any water seen at a slant): nothing in here knows about koi.

A scene gives a picture (and its water / pad masks), a perspective and a small config dict; every part gives back arrays
for frame f, a pure function of f, and every motion is a whole number of cycles per LOOP (frame LOOP == frame 0, so it loops
without a seam). Sizes: all arrays are at the OUTPUT size (Ho, Wo); S = Wo / full width (1.0 full, 0.5 half); the configs
count pixels of the FULL frame and the parts scale them by S.

  Perspective(cfg, H)        needs  cfg dict(s0, s1, q0, q1): s(y) = s0 + s1*y (scale), q(y) = q0 + q1*y (squash, height / width);
                                    H = full frame height.  gives  s(y), q(y), ground_y(y) / screen_y(Y) (pond depth <-> screen row),
                                    to_screen(X, Y), grid(S, shape) -> Grid.  Pond coordinates = the ground seen from above:
                                    X = screen x at mid-height, Y = ground depth; everything that moves lives in them, so a far
                                    thing is smaller, finer, weaker and slower on screen than a near one.
  split_light(lit, unlit, water_mask, pad_lit, extra, cfg)
                             needs  the picture lit by the sun and the SAME picture without light (an edit), 0..1 float RGB;
                                    the water mask and the pad mask of the lit picture.  gives  a Light: the light map X
                                    (M x3 multiplicative, A x3 additive rest, extra channels), the trusted mask (where the two
                                    pictures agree), the glare map, the still floor ("base") and the plain water's mean light Mn.
                                    config: LIGHT_SPLIT keys below.
  LightFlow(light, grid, cfg).at(f)
                             needs  a Light, a Grid, cfg (LIGHT keys below).  gives  (M, A, extra) for frame f: the light
                                    moving over the floor (apply with apply_light(base, M, A)).  Two copies of the light flow
                                    along different smooth fields, each as a dual phase scroll (two copies half a cycle apart,
                                    cross-faded) and meet with brighter-wins; the glare region (sun) only breathes.
  Refraction(grid, cfg).field(f, z)
                             needs  a Grid, cfg (WATER keys).  gives  (dx, dy, crest): a small displacement (px) and a crest
                                    height; z = optional map (0..1) of things deeper in the water that bend a bit more.
                                    Apply with warp() then Refraction.shade().
  Wake(grid, cfg).field(f, sources)
                             needs  a Grid, cfg (WAKE keys), and sources = array (N, 4) of [pond X, pond Y, age in frames,
                                    strength 0..1] (the caller says where a thing was `age` frames ago, taken mod LOOP so the
                                    loop stays seamless).  gives  (dx, dy, light): ring ripples spreading from the sources,
                                    summed they make a V behind a moving thing: displacement and a light modulation (crests
                                    brighter, troughs darker).  Add dx, dy to the refraction's, apply Wake.shade(img, light).
  Wake2(grid, cfg).field(f, sources)
                             needs  a Grid, cfg (WAKE2 keys), sources = array (N, 6) of [pond X, pond Y, age in frames, strength 0..1,
                                    width scale, speed scale] (the caller gives the ring births: along a body's front third, and at the tail
                                    on its beats).  gives  (dx, dy, light): every ring is a thin crest + trough band (derivative of a
                                    gaussian in radius, zero mean), so dense sources sum to arcs and a V (apex at the newest source), not a bowl.
                                    Apply with Wake2.shade(img, light): the crest is a thin bright glint (additive + multiplicative).
  CatsPaw(grid, cfg).field(f)
                             needs  a Grid, cfg (WIND keys): a few events, each a soft-edged elongated patch that slides over the pond and
                                    fades in and out.  gives  (dx, dy, light) or None when no patch is active: fine ripples inside the patch
                                    (a bit rougher / brighter glint, and a tiny jitter of everything under it, the light web included).
                                    Events must not cross the seam (start + dur <= loop) so the loop stays seamless.  Apply with CatsPaw.shade.
  perspective_from_angle(pitch_deg, H, fov_deg) / perspective_from_round_things(mask)
                             give the Perspective cfg: from the camera angle (first choice: the plan states it), else measured from
                             round, equal-sized things in the picture; a depth model only as a fallback (relative depth: order,
                             not slant strength, and a flat water surface has little depth range).
  warp(grid, img, ids, n8, dx, dy)  gathers colour (bilinear), ids and normals (nearest) through one displacement field.
  fill_around(x, valid, sigmas)     fills x where valid is False from the valid pixels around (normalised blurs).

Configs (the scene keeps them in its timeline block):
  LIGHT_SPLIT  ratio "lum" | "channel" (how the light is measured: one luminance ratio with a clamped hue, or the M5 per-channel
               ratio, which saturates orange where the floor has a little red); lum_floor; tint (lo, hi) of the hue clamp
  LIGHT        layers [dict(theta, D, period, phase, off)] (flow direction in the pond, how far a copy runs (px at the bottom),
               frames per cycle (720 % period == 0), phase of frame 0, fixed shift), glare_still, glare_shimmer,
               blend (width of the cross-fade, 0..1; None = the M5 wide window), jitter (per-pixel phase spread), shoulder
               (None or the level where highlights roll off instead of clipping to a hue), sharpen
  WATER        amp (px of bend at the bottom), lift, koi_extra (more bend for things deeper in the water), across, waves
               [(direction deg, wavelength, whole turns per loop, weight, phase)]
  WAKE2        fps, speed (pond px/s), width (pond px of the ring band), amp (px of bend at the bottom, kept <= ~1.5), light (crest glint),
               trough (how dark the trough is relative to the crest), add (additive part of the glint), life, grow, shallow
  WIND         fps, wl (pond px, ripple wavelength), speed (pond px/s the ripples run), amp (px), light, mean (patch brightening),
               events [dict(start, dur (frames), p0, p1 (pond X, Y), a, b (pond semi-axes along / across the motion))]
  WAKE         fps, speed (pond px/s the ring spreads), width (pond px), amp (px of bend at the bottom), light (crest brightening),
               life (frames a ring lives), grow (frames it takes to fade in), shallow (depth where it is gone)
"""
import math

import numpy as np
from PIL import Image, ImageFilter

TAU = 2 * math.pi


# ------------------------------------------------------------------ small image helpers (no scene knowledge)
def blur(a, sigma):
    """Gaussian blur of (H, W) or (H, W, C), edge-clamped."""
    if a.ndim == 3:
        return np.stack([blur(a[:, :, c], sigma) for c in range(a.shape[2])], -1)
    r = int(3 * sigma + 1)
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma) ** 2)
    k /= k.sum()
    for ax in (0, 1):
        p = np.pad(a, [(r, r) if i == ax else (0, 0) for i in range(2)], mode="edge")
        n = a.shape[ax]
        a = sum(k[j] * (p[j:j + n, :] if ax == 0 else p[:, j:j + n]) for j in range(len(k)))
    return a


def minmax(m, r, mx):
    """Grow (mx=True) or shrink a boolean mask by r px (square window)."""
    im = Image.fromarray((m * 255).astype(np.uint8))
    f = ImageFilter.MaxFilter if mx else ImageFilter.MinFilter
    return np.asarray(im.filter(f(2 * r + 1))) > 127


def lum(c):
    return c @ np.array([0.299, 0.587, 0.114])


def down(a, s):
    """Box-average by the integer factor s."""
    if s == 1:
        return a
    h, w = a.shape[0] // s * s, a.shape[1] // s * s
    a = a[:h, :w]
    return a.reshape(h // s, s, w // s, s, *a.shape[2:]).mean((1, 3))


def fill_around(x, valid, sigmas):
    """Fill x (H, W, C) where valid is False from the valid pixels around (normalised blur, widest first, then finer)."""
    vf = valid.astype(np.float64)
    out = np.tile(x[valid].mean(0), (x.shape[0], x.shape[1], 1))
    for sg in reversed(sigmas):
        num, den = blur(x * vf[:, :, None], sg), blur(vf, sg)
        ok = den > 0.03
        out = np.where(ok[:, :, None], num / np.maximum(den, 1e-6)[:, :, None], out)
    return np.where(valid[:, :, None], x, out)


# ------------------------------------------------------------------ the perspective
class Perspective:
    """The slant: s(y) scale, q(y) squash, and the pond (ground) coordinates behind them.  cfg = dict(s0, s1, q0, q1)."""

    def __init__(self, cfg, H):
        self.cfg, self.H = cfg, H
        self.ys = np.arange(-300, 1800, 1.0)
        yt = np.cumsum(1.0 / (self.s(self.ys) * self.q(self.ys)))
        self.yt = yt - np.interp(720, self.ys, yt) + 720          # pond depth of each screen row; Y == y at mid-height

    def s(self, y):
        return self.cfg["s0"] + self.cfg["s1"] * np.clip(y, 0, self.H)

    def q(self, y):
        return self.cfg["q0"] + self.cfg["q1"] * np.clip(y, 0, self.H)

    def ground_y(self, y):
        return float(np.interp(y, self.ys, self.yt))

    def screen_y(self, Y):
        return float(np.interp(Y, self.yt, self.ys))

    def to_screen(self, X, Y):
        """Pond (X, Y) -> screen (x, y, s, q) at that place."""
        y = self.screen_y(Y)
        s_ = float(self.s(y))
        return 540 + (X - 540) * s_, y, s_, float(self.q(y))

    def grid(self, S, shape, W, g=4):
        return Grid(self, S, shape, W, g)


def perspective_from_angle(pitch_deg, H, fov_deg=40.0):
    """The slant from the camera: it looks down `pitch_deg` below the horizon at the frame's middle row, with a vertical field of
    view `fov_deg` over H rows.  The ground seen by row y lies at angle a(y) below the horizon; a ground thing there looks
    sin(a) / sin(pitch) as big as at mid-height and squashed to sin(a).  Returns the linear fit cfg dict(s0, s1, q0, q1)
    that Perspective takes.  Use this first when the plan gives the camera angle (a generated picture can be asked for one)."""
    f = (H / 2) / np.tan(np.radians(fov_deg) / 2)
    y = np.arange(0, H + 1, 8.0)
    a = np.radians(pitch_deg) + np.arctan((y - H / 2) / f)
    s1, s0 = np.polyfit(y, np.sin(a) / np.sin(np.radians(pitch_deg)), 1)
    q1, q0 = np.polyfit(y, np.sin(a), 1)
    return dict(s0=float(s0), s1=float(s1), q0=float(q0), q1=float(q1))


def perspective_from_round_things(mask, min_area=300, roundness=0.8, mid=None):
    """The slant measured from things that are round seen from above (lily pads, stones, tiles, flowers): each blob of `mask`
    (H, W bool) that does not touch the border and fills `roundness` of its ellipse is one sample, its height / width is the
    squash q at its row.  On a ground plane both the squash and the on-screen scale go with sin(angle below the horizon) of
    that row, so s = q / q(mid): the scale needs no equal sizes (sizes of generated pads vary, and near pads merge into blobs
    that fail the roundness test).  Returns (cfg dict(s0, s1, q0, q1), report dict(n, r_q)).  A depth model is only a
    fallback: it gives order, not how strong the slant is, and a flat water surface has little depth range to read."""
    H, W = mask.shape
    lab = np.where(mask, np.arange(H * W).reshape(H, W), H * W)          # label = smallest index in the blob (min propagation)
    while True:
        m = lab.copy()
        m[1:] = np.minimum(m[1:], lab[:-1]); m[:-1] = np.minimum(m[:-1], lab[1:])
        m[:, 1:] = np.minimum(m[:, 1:], lab[:, :-1]); m[:, :-1] = np.minimum(m[:, :-1], lab[:, 1:])
        m = np.where(mask, m, H * W)
        m = np.where(mask, m.ravel()[np.minimum(m, H * W - 1)].reshape(H, W), H * W)   # jump to the label's label
        if np.array_equal(m, lab):
            break
        lab = m
    rows, q = [], []
    yy, xx = np.nonzero(mask)
    ll = lab[yy, xx]
    order = np.argsort(ll, kind="stable")
    ll, yy, xx = ll[order], yy[order], xx[order]
    cuts = np.flatnonzero(np.diff(ll)) + 1
    for ys, xs in zip(np.split(yy, cuts), np.split(xx, cuts)):
        n = len(ys)
        if n < min_area or ys.min() == 0 or xs.min() == 0 or ys.max() == H - 1 or xs.max() == W - 1:
            continue
        h, w = ys.max() - ys.min() + 1, xs.max() - xs.min() + 1
        if n < roundness * np.pi / 4 * h * w:
            continue
        rows.append(ys.mean()); q.append(h / w)
    rows, q = np.asarray(rows), np.asarray(q)
    rep = dict(n=int(len(rows)))
    if len(rows) < 4:
        return None, rep
    q1, q0 = np.polyfit(rows, q, 1)
    qm = q0 + q1 * (H / 2 if mid is None else mid)
    rep["r_q"] = float(np.corrcoef(rows, q)[0, 1])
    return dict(s0=float(q0 / qm), s1=float(q1 / qm), q0=float(q0), q1=float(q1)), rep


class Grid:
    """A coarse grid (every g px of the output) with the pond coordinates and the per-place scales of the perspective,
    plus bilinear up/down helpers.  Displacements are computed here and upsampled to the output size."""

    def __init__(self, persp, S, shape, W, g=4):
        self.persp, self.S, self.g = persp, S, g
        self.Ho, self.Wo = shape
        self.W = W
        self.gw, self.gh = self.Wo // g + 2, self.Ho // g + 2
        gx, gy = np.meshgrid(np.arange(self.gw) * g / S, np.arange(self.gh) * g / S)     # full-size screen coordinates
        gy = np.clip(gy, 0, persp.H)
        H = persp.H
        self.pX = (540 + (gx - 540) / persp.s(gy)).astype(np.float32)                    # pond coordinates of the grid
        self.pY = np.interp(gy, persp.ys, persp.yt).astype(np.float32)
        sH, qH = float(persp.s(H)), float(persp.q(H))
        self.sx = (persp.s(gy) / sH).astype(np.float32)                                   # weaker and finer toward the top
        self.sy = (persp.s(gy) * persp.q(gy) / (sH * qH)).astype(np.float32)
        self.pw = (0.35 + 0.65 * gy / H).astype(np.float32)
        self.gy = gy.astype(np.float32)
        yy, xx = np.mgrid[0:self.Ho, 0:self.Wo]
        self.X, self.Y = xx.astype(np.float32), yy.astype(np.float32)                    # output pixel grid

    def coarse(self, a):
        g = self.g
        ap = np.pad(a, ((0, self.gh * g - a.shape[0]), (0, self.gw * g - a.shape[1])), mode="edge")
        return down(ap, g)

    def up(self, v):
        g = self.g
        return np.asarray(Image.fromarray(v.astype(np.float32), "F").resize((self.gw * g, self.gh * g), Image.BILINEAR))[:self.Ho, :self.Wo]

    def gather(self, src, dx, dy):
        """src (Ho, Wo, C) sampled at (x - dx, y - dy), bilinear."""
        Ho, Wo = self.Ho, self.Wo
        sx = np.clip(self.X - dx, 0, Wo - 1.001)
        sy = np.clip(self.Y - dy, 0, Ho - 1.001)
        x0, y0 = sx.astype(np.int32), sy.astype(np.int32)
        fx, fy = (sx - x0)[:, :, None], (sy - y0)[:, :, None]
        flat = src.reshape(-1, src.shape[2])
        i00 = y0 * Wo + x0
        top = flat[i00] * (1 - fx) + flat[i00 + 1] * fx
        bot = flat[i00 + Wo] * (1 - fx) + flat[i00 + Wo + 1] * fx
        return top * (1 - fy) + bot * fy


def warp(grid, img, ids, n8, dx, dy):
    """Gather every layer through the same field: colour bilinear, ids and normals nearest."""
    Ho, Wo = grid.Ho, grid.Wo
    sx = np.clip(grid.X - dx, 0, Wo - 1.001)
    sy = np.clip(grid.Y - dy, 0, Ho - 1.001)
    x0, y0 = sx.astype(np.int32), sy.astype(np.int32)
    fx, fy = (sx - x0)[:, :, None], (sy - y0)[:, :, None]
    flat = img.reshape(-1, 3).astype(np.float32)
    i00 = y0 * Wo + x0
    out = ((flat[i00] * (1 - fx) + flat[i00 + 1] * fx) * (1 - fy) + (flat[i00 + Wo] * (1 - fx) + flat[i00 + Wo + 1] * fx) * fy)
    near = (np.rint(sy).astype(np.int32) * Wo + np.rint(sx).astype(np.int32))
    return out.astype(np.float64), ids.reshape(-1)[near].reshape(Ho, Wo), n8.reshape(-1, 3)[near].reshape(Ho, Wo, 3)


# ------------------------------------------------------------------ refraction (the pond's own ripples)
class Refraction:
    """A few small ripple patterns from different directions bend (refract) everything under the surface and lift their crests."""

    def __init__(self, grid, cfg):
        self.grid, self.cfg = grid, cfg
        self.norm = 1.0 / math.sqrt(sum(w[3] ** 2 for w in cfg["waves"]))

    def field(self, f, z, amp=None, loop=720):
        """Displacement (px, output size) and crest height for frame f; z = map (0..1, output size) of what is deeper (bends more)."""
        G, cfg = self.grid, self.cfg
        a_ = cfg["amp"] if amp is None else amp
        dx = np.zeros_like(G.pX)
        dy = np.zeros_like(G.pX)
        crest = np.zeros_like(G.pX)
        for deg, wl, n, w, ph in cfg["waves"]:
            th = math.radians(deg)
            ca, sa = math.cos(th), math.sin(th)
            a = TAU / wl * (ca * G.pX + sa * G.pY) + TAU * n * f / loop + ph
            lon, tr = np.sin(a) * w, np.cos(a) * w * cfg["across"]
            dx += lon * ca - tr * sa
            dy += lon * sa + tr * ca
            crest += np.sin(a) * w
        k = a_ * G.S * self.norm
        zg = blur(G.coarse(z), 1.5)
        mult = 1 + cfg["koi_extra"] * np.clip(zg, 0, 1)
        dx *= k * G.sx * mult
        dy *= k * G.sy * mult
        return G.up(dx), G.up(dy), G.up(crest * G.pw * self.norm)

    def shade(self, img, crest, amp=None):
        """Brighten crests, mostly where the picture is already bright."""
        a_ = self.cfg["amp"] if amp is None else amp
        lift = self.cfg["lift"] * a_ / self.cfg["amp"]
        bright = np.clip((lum(img) - 0.25) / 0.5, 0, 1)
        return np.clip(img * (1 + lift * crest * (0.4 + 0.6 * bright))[:, :, None], 0, 1)


# ------------------------------------------------------------------ wakes
class Wake:
    """Ring ripples left behind by something moving just under the surface.  Every source is a small ring in pond coordinates
    that spreads with its age (cfg speed) and fades; sources laid along a path sum to a V wake.  A ring is a crest followed by a
    trough (u * exp(-u^2 / 2), u = (distance - radius) / width).  Strength per source (0..1) is the caller's: shallow and fast
    -> 1.  Displacement is radial in the pond and mapped to the screen like the refraction (weaker and flatter near the top)."""

    def __init__(self, grid, cfg):
        self.grid, self.cfg = grid, cfg

    def field(self, f, sources):
        G, c = self.grid, self.cfg
        dx = np.zeros_like(G.pX)
        dy = np.zeros_like(G.pX)
        lt = np.zeros_like(G.pX)
        w = c["width"]
        for X0, Y0, age, st in sources:
            if st <= 0.002:
                continue
            r = c["speed"] * age / c["fps"]
            env = st * min(1.0, age / c["grow"]) * max(0.0, 1 - age / c["life"])
            if env <= 0.002:
                continue
            reach = r + 3.2 * w
            # coarse window around the source (rows by pond depth, then the columns that reach it)
            iy = np.where(np.abs(G.pY[:, 0] - Y0) < reach)[0]
            if len(iy) == 0:
                continue
            ys = slice(iy[0], iy[-1] + 1)
            ix = np.where((np.abs(G.pX[ys] - X0) < reach).any(0))[0]
            if len(ix) == 0:
                continue
            xs = slice(ix[0], ix[-1] + 1)
            ddx, ddy = G.pX[ys, xs] - X0, G.pY[ys, xs] - Y0
            d = np.sqrt(ddx * ddx + ddy * ddy) + 1e-6
            u = (d - r) / w
            ring = u * np.exp(-0.5 * u * u) * 1.6487                # peak value 1
            ring = ring * env
            dx[ys, xs] += ring * ddx / d * G.sx[ys, xs]
            dy[ys, xs] += ring * ddy / d * G.sy[ys, xs]
            lt[ys, xs] += np.where(ring > 0, ring, 0.5 * ring) * G.pw[ys, xs]      # crests bright, troughs half as dark
        k = c["amp"] * G.S
        return G.up(dx * k), G.up(dy * k), G.up(lt * c["light"])

    def shade(self, img, light):
        """Crests slightly brighter, troughs slightly darker (the part that shows in ASCII)."""
        bright = np.clip((lum(img) - 0.15) / 0.5, 0, 1)
        return np.clip(img * (1 + light * (0.6 + 0.4 * bright))[:, :, None], 0, 1)

    @staticmethod
    def shallowness(depth, shallow=0.8):
        """1 at depth 0, 0 from `shallow` on (smooth)."""
        t = min(1.0, max(0.0, 1 - depth / shallow))
        return t * t * (3 - 2 * t)


def crest_shade(img, light, cfg, koi=None, warm=None):
    """Colour of a crest.  cfg["hue"] = "fixed" (M7): multiplicative + a cyan additive.  "water" (M8): the crest is the same water a little
    brighter: multiplicative only, plus (for the ASCII, where the water is dark) an additive in the LOCAL water's own hue, warmed toward
    the sun's in the glare region (`warm`, 0..1).  koi: 0..1 coverage; the wake does not light a koi (it only bends it), cfg["koi_keep"]
    of the light stays there."""
    bright = np.clip((lum(img) - 0.15) / 0.5, 0, 1)
    if koi is not None and cfg.get("hue") == "water":
        light = light * (1 - (1 - cfg.get("koi_keep", 0.15)) * koi)
    crest = np.clip(light, 0, None)
    out = img * (1 + cfg["light"] * light * (0.6 + 0.4 * bright))[:, :, None]
    if cfg.get("hue", "fixed") == "fixed":
        out = out + (cfg["add"] * crest)[:, :, None] * np.array([0.85, 1.0, 1.0])
    else:
        hue = img / np.maximum(lum(img), 0.03)[:, :, None]
        hue = np.clip(hue, 0, 2.5)
        if warm is not None:
            hue = hue + (np.array(cfg.get("sun", (1.25, 1.0, 0.6))) - hue) * (cfg.get("warm", 0.6) * warm)[:, :, None]
        out = out + (cfg["add"] * crest)[:, :, None] * hue
    return np.clip(out, 0, 1)


# ------------------------------------------------------------------ wakes v2 (a thin ring band, born at the head)
class Wake2:
    """Ring ripples of something moving just under the surface.  Each source is a ring in pond coordinates that spreads with its
    age (cfg speed x the source's speed scale); its profile is a thin zero-mean band, u * exp(-u^2 / 2) with u = (distance - radius)
    / width (crest outside, trough inside).  Sources laid along a path (the caller births one every few frames at the head of the
    body) sum to arcs whose envelope is a V with its apex at the newest source; a ring slower than the body leaves the arms behind.
    Light: crests are a bright glint, troughs only a little darker (cfg trough), so the sum has no dark bowl.  Displacement is
    radial in the pond, mapped like the refraction, and clamped to cfg amp.  Strength per source (0..1) is the caller's."""

    def __init__(self, grid, cfg):
        self.grid, self.cfg = grid, cfg

    def field(self, f, sources):
        G, c = self.grid, self.cfg
        dx = np.zeros_like(G.pX)
        dy = np.zeros_like(G.pX)
        lt = np.zeros_like(G.pX)
        sh = np.zeros_like(G.pX)
        for X0, Y0, age, st, wsc, vsc in sources:
            if st <= 0.002:
                continue
            w = c["width"] * wsc
            r = c["speed"] * vsc * age / c["fps"]
            env = st * min(1.0, (age + 1) / c["grow"]) * max(0.0, 1 - age / c["life"])
            if env <= 0.002:
                continue
            reach = r + 3.2 * max(w, c["sheen_w"] * wsc)
            iy = np.where(np.abs(G.pY[:, 0] - Y0) < reach)[0]
            if len(iy) == 0:
                continue
            ys = slice(iy[0], iy[-1] + 1)
            ix = np.where((np.abs(G.pX[ys] - X0) < reach).any(0))[0]
            if len(ix) == 0:
                continue
            xs = slice(ix[0], ix[-1] + 1)
            ddx, ddy = G.pX[ys, xs] - X0, G.pY[ys, xs] - Y0
            d = np.sqrt(ddx * ddx + ddy * ddy) + 1e-6
            u = (d - r) / w
            ring = u * np.exp(-0.5 * u * u) * 1.6487 * env             # peak 1 at the crest, zero mean
            dx[ys, xs] += ring * ddx / d * G.sx[ys, xs]
            dy[ys, xs] += ring * ddy / d * G.sy[ys, xs]
            lt[ys, xs] += np.where(ring > 0, ring, c["trough"] * ring) * G.pw[ys, xs]
            # the rough water the ring leaves: a wide soft band under the thin one (what a cell of ASCII can see)
            sh[ys, xs] += env * np.exp(-0.5 * ((d - r) / (c["sheen_w"] * wsc)) ** 2) * G.pw[ys, xs]
        lt += c["sheen"] * sh
        k = c["amp"] * G.S
        dxu, dyu = G.up(dx * k), G.up(dy * k)
        mag = np.hypot(dxu, dyu)
        cap = np.minimum(1.0, 1.5 * G.S / np.maximum(mag, 1e-6))        # never more than 1.5 px (full size) of bend
        return dxu * cap, dyu * cap, G.up(lt)

    def shade(self, img, light, koi=None, warm=None):
        """Crests: a thin glint, the same water a little brighter (see crest_shade); troughs barely darker."""
        return crest_shade(img, light, self.cfg, koi, warm)

    shallowness = staticmethod(Wake.shallowness)


# ------------------------------------------------------------------ wind patches (cat's paws)
class CatsPaw:
    """Occasional patches of fine ripples sliding over a calm pond.  An event is an ellipse in pond coordinates (semi-axes a along its
    motion, b across) with a soft edge, moving from p0 to p1 over `dur` frames and fading in and out (sin^2).  Inside, four short
    wave trains (different directions and lengths, phase wobbling across the patch so no lattice shows) run along the wind: they give a rougher, brighter glint (light) and bend what is under the
    water by a tiny amount (that is the jitter of the light web).  Computed at output resolution inside the patch's box only; pond
    coordinates (and so the perspective) come from the grid, so the ripples are finer and weaker toward the top."""

    def __init__(self, grid, cfg, loop=720):
        self.grid, self.cfg, self.loop = grid, cfg, loop
        for e in cfg["events"]:
            assert e["start"] >= 0 and e["start"] + e["dur"] <= loop, "a wind event must not cross the seam"
        self._fine = None

    def _fine_grid(self):
        if self._fine is None:
            G = self.grid
            self._fine = (G.up(G.pX), G.up(G.pY), G.up(G.sx), G.up(G.sy), G.up(G.pw))
        return self._fine

    def active(self, f):
        return [e for e in self.cfg["events"] if e["start"] <= f < e["start"] + e["dur"]]

    def field(self, f):
        ev = self.active(f)
        if not ev:
            return None
        G, c = self.grid, self.cfg
        PX, PY, SX, SY, PW = self._fine_grid()
        dx = np.zeros_like(PX)
        dy = np.zeros_like(PX)
        lt = np.zeros_like(PX)
        for e in ev:
            t = (f - e["start"]) / e["dur"]
            env = math.sin(math.pi * t) ** 2
            p0, p1 = np.array(e["p0"], float), np.array(e["p1"], float)
            ctr = p0 + (p1 - p0) * t
            dirv = (p1 - p0) / max(np.hypot(*(p1 - p0)), 1e-6)
            per = np.array([-dirv[1], dirv[0]])
            # box (output px) from the coarse grid
            cu = ((((G.pX - ctr[0]) * dirv[0] + (G.pY - ctr[1]) * dirv[1]) / e["a"]) ** 2
                  + (((G.pX - ctr[0]) * per[0] + (G.pY - ctr[1]) * per[1]) / e["b"]) ** 2)
            ii = np.where(cu < 1.1)
            if len(ii[0]) == 0:
                continue
            g = G.g
            y0, y1 = max(0, (ii[0].min() - 1) * g), min(G.Ho, (ii[0].max() + 2) * g)
            x0, x1 = max(0, (ii[1].min() - 1) * g), min(G.Wo, (ii[1].max() + 2) * g)
            ys, xs = slice(y0, y1), slice(x0, x1)
            ddx, ddy = PX[ys, xs] - ctr[0], PY[ys, xs] - ctr[1]
            sa = ddx * dirv[0] + ddy * dirv[1]
            sb = ddx * per[0] + ddy * per[1]
            r2 = (sa / e["a"]) ** 2 + (sb / e["b"]) ** 2
            m = np.clip(1 - r2, 0, 1)
            m = m * m * (3 - 2 * m) * env
            tsec = f / c["fps"]
            pat = 0
            gx = np.zeros_like(m)
            gy = np.zeros_like(m)
            for j, (rot, wsc) in enumerate(((-47, 1.0), (-9, 0.77), (21, 1.31), (58, 0.9))):
                th = math.radians(rot)
                kd = np.array([dirv[0] * math.cos(th) - dirv[1] * math.sin(th), dirv[0] * math.sin(th) + dirv[1] * math.cos(th)])
                wl = c["wl"] * wsc
                ph = TAU / wl * (ddx * kd[0] + ddy * kd[1]) - TAU * c["speed"] * tsec / wl + 2.1 * j + e.get("seed", 0) + 0.7 * np.sin(sb / (2.7 * wl) + j)
                pat = pat + np.sin(ph)
                cs = np.cos(ph)
                gx += cs * kd[0]
                gy += cs * kd[1]
            pat = pat / 1.9
            glint = np.clip(pat, 0, 1.2) ** 1.5
            glint = glint * (0.45 + 0.55 * np.sin(sa / 37.0 + 1.3 + 0.9 * np.sin(sb / 23.0)) * np.sin(sb / 29.0 + 0.6 * np.sin(sa / 41.0) + e.get("seed", 0)) ** 2 * 1.0)   # gusty, not a lattice
            lt[ys, xs] += m * (c["mean"] + glint) * PW[ys, xs]
            k = c["amp"] * G.S / 1.9
            dx[ys, xs] += m * gx * k * SX[ys, xs]
            dy[ys, xs] += m * gy * k * SY[ys, xs]
        return dx, dy, lt * c["light"]

    def shade(self, img, light, koi=None, warm=None):
        return crest_shade(img, light, dict(self.cfg, light=1.0), koi, warm)      # field() has applied cfg light already


# ------------------------------------------------------------------ the pond's own light
class Light:
    """What split_light returns (full size): X = [M (3) | A (3) | extra...], trusted, glare, base, Mn, pu, stats."""

    def __init__(self, **kw):
        self.__dict__.update(kw)


def split_light(lit, unlit, water_mask, pad_lit, extra=None, cfg=None, pad_rule=-0.09):
    """Split the light from the floor.  lit / unlit: (H, W, 3) 0..1; water_mask / pad_lit: (H, W) bool; extra: (H, W) or None
    (one more channel flowed with the light, e.g. a highlight map).

    Trusted = water where neither picture has a pad (the edit may have redrawn pads: unlit pads are yellowish green, R - B > pad_rule,
    water is teal); outside it the light is filled in from around, so the moving light has no holes.
    cfg["ratio"]:
      "channel" the M5 way: M = lit / max(unlit, 0.07) per channel (cap 6) + an additive rest where the cap bites.  The sun is
                warm (R x2 over G x1.14) and the unlit R is tiny, so wherever the floor has a little more red than the water
                (a submerged pad the edit turned teal) the moving warm line saturates to orange.
      "lum"     one luminance ratio Ml = lum(lit) / max(lum(unlit), lum_floor) and a hue T_c = (M_c / Ml, smoothed) clamped to
                tint x the plain water's hue, so a bright line brightens a reddish floor without turning it orange; the additive
                rest is what the model cannot make, kept hue-neutral."""
    cfg = cfg or {}
    ratio = cfg.get("ratio", "lum")
    pu = minmax(minmax(unlit[:, :, 0] - unlit[:, :, 2] > pad_rule, 2, False), 2, True)
    trusted = ~minmax(pad_lit, 5, True) & ~minmax(pu, 6, True)
    tw = trusted.astype(np.float64)
    sm = lambda x: blur(x * tw[:, :, None], 0.8) / np.maximum(blur(tw, 0.8), 1e-3)[:, :, None]
    M = np.clip(lit / np.maximum(unlit, 0.07), 0, 6)
    A = np.clip(lit - unlit * M, 0, None)
    Xl = [sm(M), sm(A)] + ([extra[:, :, None]] if extra is not None else [])
    X = np.concatenate(Xl, 2)
    X = fill_around(X, trusted, (6, 24, 80))
    glare = np.clip((blur(lum(X[:, :, :3]), 22) - 1.35) / 0.55, 0, 1)
    glare = glare * glare * (3 - 2 * glare)
    ref = trusted & (glare < 0.05)
    if ratio == "lum":
        # the plain water's hue (mean channel ratio over its luminance ratio) and a clamp around it
        Ml = np.clip(lum(lit) / np.maximum(lum(unlit), cfg.get("lum_floor", 0.10)), 0, 6)
        Mc = np.clip(lit / np.maximum(unlit, 0.07), 0, 6)
        Tn = Mc[ref].mean(0) / Ml[ref].mean()
        lo, hi = cfg.get("tint", (0.0, 1.35))
        T = blur(np.clip(Mc / np.maximum(Ml, 1e-3)[:, :, None], 0, 4), 3.0)
        T = np.clip(T, Tn * lo, Tn * hi)
        Mx = Ml[:, :, None] * T
        res = np.clip(lit - unlit * Mx, 0, None)
        if cfg.get("res_hue", "water") == "sun":
            # the sparkles are the sun's: their hue is the mean colour of the brightest residual (lit - unlit x model) in the trusted water
            rl = lum(res)
            top = trusted & (rl > np.quantile(rl[trusted], 0.995))
            Ts = res[top].mean(0)
            Ts = Ts / lum(Ts)
            res = lum(res)[:, :, None] * Ts[None, None, :]
        else:
            res = lum(res)[:, :, None] * (Tn / lum(Tn))[None, None, :]         # hue-neutral: the water's own warmth
        Xl = [sm(Mx), sm(res)] + ([extra[:, :, None]] if extra is not None else [])
        X = fill_around(np.concatenate(Xl, 2), trusted, (6, 24, 80))
        glare = np.clip((blur(lum(X[:, :, :3]), 22) - 1.35) / 0.55, 0, 1)
        glare = glare * glare * (3 - 2 * glare)
        ref = trusted & (glare < 0.05)
    Mn = X[:, :, :3][ref].mean(0).astype(np.float32)           # the plain water's mean light, per channel
    # the floor: the unlit water, pads of either image filled from the water around
    ok = ~minmax(pu, 3, True) & ~minmax(pad_lit, 2, True)
    base = np.where(ok[:, :, None], unlit, fill_around(unlit, ok, (4, 16, 60)))
    # lit water where the edit drew something else (a pad, a stem): keep the lit picture there, divided by its smooth light
    zone = minmax(pu, 3, True) & ~minmax(pad_lit, 2, True)
    base = np.where(zone[:, :, None], np.clip(lit / np.maximum(X[:, :, :3], 0.3), 0, 1), base)
    return Light(X=X, trusted=trusted, glare=glare, base=base, Mn=Mn, pu=pu,
                 untrusted=float(1 - trusted[water_mask].mean()), unlit_pad_in_water=float((pu & ~pad_lit).sum()))


def apply_light(base, M, A, shoulder=None):
    """Picture = floor x light + rest.  shoulder: where the brightest channel passes it, roll the whole colour off (keeping its hue)
    instead of clipping channel by channel (which turns a bright warm line orange)."""
    x = np.clip(base * M + A, 0, None)
    if shoulder:
        m = x.max(2)
        over = m > shoulder
        room = 1.0 - shoulder
        tgt = shoulder + room * np.tanh((m - shoulder) / room)
        x = x * np.where(over, tgt / np.maximum(m, 1e-6), 1.0)[:, :, None]
    return np.clip(x, 0, 1)


class LightFlow:
    """The light moving over the still floor.  light: a Light made at full size; grid: a Grid (output size); cfg: LIGHT.

    Two layers; each layer is the light map displaced along its own smooth direction field (pond coordinates, finer / slower
    toward the top, cut in the glare) as a dual phase scroll: two copies half a cycle apart, each displaced by tau * D with
    tau = -1..1 over its cycle and faded in and out, so neither runs away.  The layers meet with brighter-wins (whole pixels: a
    per-channel max would split the hue)."""

    def __init__(self, light, grid, cfg, loop=720):
        self.G, self.cfg, self.loop = grid, cfg, loop
        S = grid.S
        f = 2 if S == 0.5 else 1
        X = light.X
        sg = cfg.get("sharpen", 0)
        if sg:
            # the flow smears the web a little (bilinear gathers, cross-fades): sharpen the still map once, luminance-wise
            Mx = X[:, :, :3]
            L = lum(Mx)
            Lb = blur(L, 1.6)
            gain = 1 + sg * np.clip((L - Lb) / np.maximum(Lb, 0.3), -0.5, 1.0)
            X = X.copy()
            X[:, :, :3] = Mx * gain[:, :, None]
        self.LM = down(X, f).astype(np.float32)
        self.trusted = down(light.trusted.astype(np.float64), f)
        self.glare = down(light.glare, f).astype(np.float32)
        self.Mn = light.Mn
        gg = grid.coarse(self.glare)
        slow = (0.5 + 0.5 * grid.gy / grid.persp.H) * (1 - cfg["glare_still"] * gg)
        self.flow = []
        for li, L in enumerate(cfg["layers"]):
            a1, a2 = 1.7 * li + 0.4, 2.9 * li + 1.1
            th = (math.radians(L["theta"]) + 0.8 * np.sin(TAU * grid.pX / 650 + a1) + 0.6 * np.sin(TAU * grid.pY / 520 + a2)
                  + 0.4 * np.sin(TAU * (grid.pX + grid.pY) / 900 + li))
            vx = np.cos(th) * grid.sx * slow * L["D"] * S
            vy = np.sin(th) * grid.sy * slow * L["D"] * S
            still = (1 - cfg["glare_still"] * self.glare)          # the pattern shift fades out in the glare too
            self.flow.append((grid.up(vx), grid.up(vy), L["off"][0] * S * still, L["off"][1] * S * still))
        yy, xx = np.mgrid[0:grid.Ho, 0:grid.Wo]
        self.breath = (np.sin(xx / (S * 97.0) + 1.3) + np.sin(yy / (S * 71.0) - 0.7) + np.sin((xx + yy) / (S * 130.0))).astype(np.float32)
        # a smooth per-pixel phase spread, so the cross-fades of a layer do not all happen at the same instant everywhere
        self.jit = (np.sin(xx / (S * 163.0) + 0.6) * np.cos(yy / (S * 121.0) + 2.0)).astype(np.float32)
        self.comp = np.ones(3, np.float32)
        self.comp = self._mean_ratio()

    def _mean_ratio(self):
        """A constant per channel so max-ing two layers does not make the pond brighter than the picture it came from."""
        ref = (self.trusted > 0.99) & (self.glare < 0.05)
        acc = 0
        frames = (0, 180, 360, 540)
        for f in frames:
            acc = acc + self.at(f)[0][ref].mean(0) / len(frames)
        return (self.LM[:, :, :3][ref].mean(0) / acc).astype(np.float32)

    def _layer(self, L, vx, vy, ox, oy, fl):
        cfg = self.cfg
        ph = (fl / L["period"] + L["phase"]) % 1.0
        bw, jit = cfg.get("blend"), cfg.get("jitter", 0.0)
        if bw is None:                                                  # M5: a wide window, both copies mostly present
            parts = []
            for k in (0.0, 0.5):
                p = (ph + k) % 1.0
                parts.append((min(1.0, 1.6 * (1 - abs(2 * p - 1))), 2 * p - 1))
            tot = parts[0][0] + parts[1][0]
            lay = 0
            for w, tau in parts:
                lay = lay + (w / tot) * self.gather(vx, vy, ox, oy, tau)
            return lay
        # narrow: one copy at a time except in a short cross-fade; there brighter-wins (two copies of a line, each crisp,
        # instead of one smeared line).  The phase is spread a little per pixel (smooth), so the fade is not everywhere at once.
        p1 = (ph + jit * self.jit) % 1.0 if jit else np.full_like(vx, ph)
        p1 = np.asarray(p1, np.float32)
        u1 = 1 - np.abs(2 * p1 - 1)                                      # copy 1 is "home" at u = 1; copy 2 has u2 = 1 - u1
        t = np.clip((u1 - 0.5) / bw + 0.5, 0, 1)
        w1 = t * t * (3 - 2 * t)
        tau1 = 2 * p1 - 1
        p2 = (p1 + 0.5) % 1.0
        tau2 = 2 * p2 - 1
        c1 = self.gather(vx, vy, ox, oy, tau1)
        c2 = self.gather(vx, vy, ox, oy, tau2)
        mean = c1 * w1[:, :, None] + c2 * (1 - w1)[:, :, None]
        l1, l2 = lum(c1[:, :, :3]), lum(c2[:, :, :3])
        s = (1 / (1 + np.exp(-12 * (l1 - l2))))[:, :, None].astype(np.float32)
        best = c1 * s + c2 * (1 - s)
        m = (4 * w1 * (1 - w1))[:, :, None]
        return mean + m * (best - mean)

    def gather(self, vx, vy, ox, oy, tau):
        return self.G.gather(self.LM, vx * tau + ox, vy * tau + oy)

    def at(self, f):
        """The moving light of frame f: (M x comp (3), A (3), extra (1)) on the output grid."""
        fl = f % self.loop
        S = self.G.S
        layers = [self._layer(L, vx, vy, ox, oy, fl) for L, (vx, vy, ox, oy) in zip(self.cfg["layers"], self.flow)]
        # where the two layers meet the brighter one wins, whole pixels
        l0, l1 = (0.299 * l[:, :, 0] + 0.587 * l[:, :, 1] + 0.114 * l[:, :, 2] for l in layers)
        t = (1 / (1 + np.exp(-self.cfg.get("meet", 8) * (l0 - l1))))[:, :, None].astype(np.float32)
        best = layers[0] * t + layers[1] * (1 - t)
        M = best[:, :, :3] * (1 + (self.comp - 1) * (1 - self.glare[:, :, None]))
        A, h = best[:, :, 3:6], best[:, :, 6]
        br = 1 + self.cfg["glare_shimmer"] * self.glare * np.sin(TAU * 2 * fl / self.loop + self.breath)
        return M * br[:, :, None], A * br[:, :, None], h
