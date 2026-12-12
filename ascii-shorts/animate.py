"""③ Animate: the scene at time t as an ordinary HDR picture, before any glyphs.

The ASCII renderer (ascii.py) only sees what this returns, so everything that happens in
the scene happens here, in image space: the camera with depth parallax, the hero's swim
and its shadow, aerial perspective, twinkles and breathing lights.

frame(t) -> dict of picture-sized planes (PH x PW):
  rgb      HDR color; values above 1 are light that overflows into the glow
  spark    twinkle strength, for the renderer's sparkle glyphs
  layer    depth layer index per pixel (the hero's pixels carry the hero's layer)
  vis      0 hidden .. 1 shown: the build and disperse of the loop
  decode   pixel is mid-transition (the renderer shows scrambled glyphs there)
  rim      HDR color of the hero's outline while its body is empty, else 0
  edge_dir outline glyph direction 0..3 where rim is lit, else -1

Smooth fields (timings, twinkles, light cores, shadow) are computed per 4x6 px block and
repeated; the plate and the hero are sampled per pixel.
"""
import numpy as np
from materials import STYLES
from PIL import Image
from analyze import PW, PH, CW as LW, CH as LH, COLS as LC, ROWS as LR, cover
from scene import ROOT
from timeline import visibility, light_gain, twinkle, breath, smoothstep, camera, hero_pose


def bilinear(img, y, x):
    """Sample img (h, w[, c]) at float pixel coordinates, clamped at the border."""
    h, w = img.shape[:2]
    y = np.clip(y, 0, h - 1.001); x = np.clip(x, 0, w - 1.001)
    y0f, x0f = np.floor(y), np.floor(x)
    fy, fx = y - y0f, x - x0f                       # stays float32 (y - int32 would be float64)
    y0, x0 = y0f.astype(np.int32), x0f.astype(np.int32)
    if img.ndim == 3:
        fy, fx = fy[..., None], fx[..., None]
    a, b = img[y0, x0], img[y0, x0 + 1]
    c, d = img[y0 + 1, x0], img[y0 + 1, x0 + 1]
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy


def through_camera(py, px, focus, z, drift, parallax):
    """Where a screen position looks in the picture, for content with this parallax."""
    zk = 1 + z * parallax
    return (focus[1] + (py - focus[1]) / zk + drift[1] * parallax,
            focus[0] + (px - focus[0]) / zk + drift[0] * parallax)


def desaturate(c, amount):
    g = c.mean(-1, keepdims=True)
    return c * (1 - amount) + g * amount


class Engine:
    def __init__(self, S):
        self.S = S
        self.preset = P = S.preset
        self.layers_used = S.layers_used
        work = ROOT / "work" / S.name
        self.plate = np.asarray(cover(Image.open(work / "background.png").convert("RGB"), PW, PH), np.float32) / 255
        self.style = None                    # what the plate is made of (materials.py), if the scene asks
        if S.spec.get("materials"):
            from materials import style_map
            self.style = style_map(work)
        self.py, self.px = np.mgrid[0:PH, 0:PW].astype(np.float32) + 0.5
        self.by, self.bx = np.mgrid[0:LR, 0:LC].astype(np.float32) + 0.5
        self.by *= LH; self.bx *= LW
        self.oy, self.ox = self.py - up(self.by), self.px - up(self.bx)   # offset from the block center
        p0, p1 = P["camera"]["parallax"]
        self.p0, self.p1 = p0, p1
        # The hero was generated on its own: level it onto the plate's tone range (black stays
        # at the plate's floor, its brightest parts reach the plate's top), keeping every hue.
        from ascii import tone_of
        body = S.hero_alpha > 0.5
        ht = tone_of(S.hero_rgb)
        h1 = np.percentile(ht[body], 99.5)
        p0_, p1_ = np.percentile(tone_of(self.plate), [1, 99.5])
        lev = p0_ + np.clip(ht / max(h1, 1e-6), 0, 1) * (p1_ - p0_)
        self.hero_rgb = (S.hero_rgb * (lev / np.maximum(ht, 1e-3))[..., None]).astype(np.float32)

    def hero_coords(self, sy, sx, pose):
        """Picture position -> float coordinates in the hero image, following its pose."""
        S = self.S
        off, rot = pose
        dy, dx = sy - (S.hero_center[1] + off[1]), sx - (S.hero_center[0] + off[0])
        c, s = float(np.cos(-rot)), float(np.sin(-rot))
        qx = (c * dx - s * dy) / S.hero_scale + S.hero_size[0] / 2
        qy = (s * dx + c * dy) / S.hero_scale + S.hero_size[1] / 2
        inb = (qx >= 0) & (qy >= 0) & (qx < S.hero_size[0] - 1) & (qy < S.hero_size[1] - 1)
        return qy, qx, inb

    def frame(self, t):
        S = self.S; P = S.preset; T = S.T; tl = P["timeline"]; ex = P["exposure"]
        z, drift = camera(t, T, P["camera"])
        pose = hero_pose(t, T, S.spec["hero"]["motion"])
        # Python floats and float32 arrays: a numpy float64 scalar would turn every plane float64.
        z, drift = float(z), drift.astype(np.float32)
        pose = (pose[0].astype(np.float32), float(pose[1]))

        # ---- per block (the 4x6 px analysis cell): everything that is smooth at that scale.
        # Full resolution is kept for the plate and the hero only; the rest would just make
        # the engine memory-bound.
        by, bx = self.by, self.bx
        mid = (self.p0 + self.p1) / 2
        sy, sx = through_camera(by, bx, S.hero_center, z, drift, mid)
        d = bilinear(S.depth, sy / LH - 0.5, sx / LW - 0.5)
        par = self.p0 + (self.p1 - self.p0) * d
        sy, sx = through_camera(by, bx, S.hero_center, z, drift, par)
        li = np.clip((sy / LH).astype(np.int32), 0, LR - 1)
        lj = np.clip((sx / LW).astype(np.int32), 0, LC - 1)
        g = lambda a: a[li, lj]

        # Aerial perspective, continuous in depth, only when the scene really has distance.
        atm = S.atmo * (1 - d)
        desat = P["atmosphere"]["desat"] * atm
        mult = 1 - P["atmosphere"]["dim"] * atm
        # The hero's shadow on what lies under it, away from the light.
        sh = P["hero"]["shadow"]
        hy, hx = through_camera(by, bx, S.hero_center, z, drift, S.hero_parallax)
        oy = sh["offset"][1] * S.hero_size[1] * S.hero_scale
        ox = sh["offset"][0] * S.hero_size[0] * S.hero_scale
        qy, qx, inb = self.hero_coords(hy - oy, hx - ox, pose)
        mult = mult * (1 - sh["strength"] * hero_presence(t, tl) * np.where(inb, bilinear(S.hero_shadow, qy, qx), 0))

        times = {k: g(a) for k, a in S.times.items()}
        on = light_gain(t, times)
        # Highlights twinkle, each with its own peak and rhythm.
        spark = g(S.highlight) * on * (0.4 + 1.6 * twinkle(t, T, g(S.k), g(S.phase), g(S.amp)))
        neon = g(S.neon)
        # Light sources breathe: the lit core shrinks and returns, never grows past its own size.
        rho = g(S.light_rho)
        r = breath(t, T, P["lights"]["breath_cycles"], g(S.light_phase), P["lights"]["breath_shrink"])
        fin = np.isfinite(rho)
        core = np.where(fin, smoothstep(r + 0.08, r - 0.08, np.where(fin, rho, 9)), 0) * on
        boost = 1 + core * (P["lights"]["boost"] - 1)
        # pixel = plate * mul + add
        mul = (mult * boost)[..., None]
        add = neon * ((spark * 1.8 * ex) * boost + core * 0.6 * ex)[..., None]
        vis, decode = visibility(t, times)

        # ---- per pixel: the plate through the camera. Inside a block the parallax is constant,
        # so a pixel's position is its block's plus its offset, zoomed.
        zk = up(1 + z * par)
        psy = up(sy) + self.oy / zk
        psx = up(sx) + self.ox / zk
        rgb = bilinear(self.plate, psy - 0.5, psx - 0.5)
        form = rgb.copy()                    # the picture without added light: what shapes the glyphs
        if S.atmo:
            rgb = desaturate(rgb, up(desat)[..., None])
        rgb = rgb * up(mul) + up(add)
        spark, vis, decode = up(spark), up(vis), up(decode)
        layer = up(g(S.depth_level))
        style = None
        if self.style is not None:          # nearest plate pixel through the camera: ids don't blend
            style = self.style[np.clip(psy.astype(np.int32), 0, PH - 1), np.clip(psx.astype(np.int32), 0, PW - 1)]
        rim = np.zeros_like(rgb)
        edge_dir = np.full(layer.shape, -1, np.int8)

        # ---- hero, composited over the background, inside its screen box only
        y0, y1, x0, x1 = self.hero_box(z, drift, pose)
        if y1 > y0 and x1 > x0:
            win = (slice(y0, y1), slice(x0, x1))
            hy, hx = through_camera(self.py[win], self.px[win], S.hero_center, z, drift, S.hero_parallax)
            qy, qx, inb = self.hero_coords(hy, hx, pose)
            qyi = np.clip(qy.astype(np.int32), 0, int(S.hero_size[1]) - 1)
            qxi = np.clip(qx.astype(np.int32), 0, int(S.hero_size[0]) - 1)
            a = np.where(inb, bilinear(S.hero_alpha, qy, qx), 0)
            under = rgb[win]
            # The hero sits in the scene: a little of the surrounding color gets into it.
            w = P["hero"]["tint"]
            hrgb = ((1 - w) * bilinear(self.hero_rgb, qy, qx) + w * under) * P["hero"]["exposure"]
            hon = smoothstep(tl["ignite"][0], tl["ignite"][0] + 0.8, t) * (1 - smoothstep(tl["lights_off"][1] - 0.6, tl["lights_off"][1], t))
            hdist = S.hero_dist[qyi, qxi]
            hspark = S.hero_highlight[qyi, qxi] * hon * (0.3 + 1.2 * twinkle(t, T, 23, hdist * 40, 1.0))
            hneon = S.hero_neon[qyi, qxi]
            hrgb = hrgb + hneon * (hspark * 1.6 * ex)[..., None]
            rgb[win] = under * (1 - a)[..., None] + hrgb * a[..., None]
            form[win] = form[win] * (1 - a)[..., None] + bilinear(self.hero_rgb, qy, qx) * a[..., None]
            body = inb & (a > 0.5)
            spark[win] = np.where(body, hspark, spark[win])
            layer[win][body] = S.hero_layer
            if style is not None:
                style[win][body] = STYLES.index("hero")   # look.styles.hero, if any; else the look's own glyphs

            # The fill grows from the hero's center and shrinks back; the outline holds the shape
            # while the body is empty and gives way to it once filled.
            f0, f1 = tl["hero_fill"]; u0, u1 = tl["hero_unfill"]
            fill = smoothstep(f0 + (f1 - f0 - 0.4) * hdist, f0 + (f1 - f0 - 0.4) * hdist + 0.4, t)
            unfill = smoothstep(u0 + (u1 - u0 - 0.4) * hdist, u0 + (u1 - u0 - 0.4) * hdist + 0.4, t)
            hvis = fill * (1 - unfill)
            vis[win] = np.where(body, hvis, vis[win])
            decode[win] = np.where(body, (hvis > 0) & (hvis < 1), decode[win])
            outline = body & S.hero_outline[qyi, qxi] & (hvis < 1)
            rim[win] = np.where(outline[..., None], hneon * (ex * (1.0 + 0.6 * hon) * (1 - hvis))[..., None], 0)
            edge_dir[win] = np.where(outline, S.hero_edge_dir[qyi, qxi], -1)
        extra = {"style": style} if style is not None else {}
        return dict(**extra, rgb=rgb.astype(np.float32), form=form.astype(np.float32), spark=spark.astype(np.float32), layer=layer,
                    vis=vis.astype(np.float32), decode=decode, rim=rim.astype(np.float32), edge_dir=edge_dir)

    def hero_box(self, z, drift, pose):
        """Screen rows and columns the hero can cover this frame (a circle around it, padded)."""
        S = self.S
        zk = 1 + z * S.hero_parallax
        c = S.hero_center + pose[0]
        # through_camera inverted: screen = focus + (picture - focus - drift * parallax) * zoom
        sy = S.hero_center[1] + (c[1] - S.hero_center[1] - drift[1] * S.hero_parallax) * zk
        sx = S.hero_center[0] + (c[0] - S.hero_center[0] - drift[0] * S.hero_parallax) * zk
        r = 0.5 * np.hypot(*S.hero_size) * S.hero_scale * zk + 8
        return (max(int(sy - r), 0), min(int(sy + r) + 1, PH), max(int(sx - r), 0), min(int(sx + r) + 1, PW))

    def rest(self):
        """The plain picture with the hero in place and no lights: the renderer's tone reference."""
        S = self.S; tl = S.preset["timeline"]
        t = (tl["hero_fill"][1] + tl["build"][0]) / 2
        f = self.frame(t)
        return f["rgb"]


def up(a):
    """Block grid (LR, LC[, c]) -> picture pixels, each block repeated over its 4x6 px."""
    return np.repeat(np.repeat(a, LH, 0), LW, 1)


def hero_presence(t, tl):
    """0 before the hero fills in, 1 while it is whole, back to 0 as it empties."""
    return smoothstep(tl["hero_fill"][0], tl["hero_fill"][1], t) * (1 - smoothstep(tl["hero_unfill"][0], tl["hero_unfill"][1], t))
