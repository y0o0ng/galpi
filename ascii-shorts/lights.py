"""Lights for code scenes: one way to draw anything that shines.

A light is its body: a shape (disc, rect, point), a size, a color and a strength over time.
Everything else follows from the body, through the signed distance d to its edge (negative
inside) and its size s (equivalent radius, px):

  body     the light's own color over its shape, brightest in a rim along the edge
           (rim width = look.rim x s, at least look.rim_min px), like a lit lens
  core     a whitened center (radius look.core x s, at least half a glyph cell), the body's
           color bleached toward white by look.white
  blend    past the core, a band look.blend x s wide where saturation and brightness ease from
           the core back to the body, so the two read as one light
  halo     the body's color spilling outside its edge, fading over look.halo x s (at least
           look.halo_min px)
  sparkle  a sparkle glyph on the glyph cell holding the body's center, as strong as the body

A small body is a point light: its core is one cell and its halo reaches the neighbours,
which reads as a small plus. The look (the fractions above) lives in the preset under
"light"; scenes give only bodies and their timing.
"""
import numpy as np
from analyze import PW, PH

CELL = (8, 12)                       # glyph cell of the layer code scenes draw on (px)


def frac_xy(v):
    return v[0] * PW, v[1] * PH


class Light:
    """shape: {"shape": "disc", "at": [x, y], "r": r} | {"shape": "rect", "rect": [x0, y0, x1, y1]}
    | {"shape": "point", "at": [x, y]}, in fractions of the frame (r of its width)."""

    def __init__(self, shape, color, look):
        self.look = look
        self.color = np.array(color, np.float32)
        kind = shape["shape"]
        if kind == "rect":
            x0, y0 = frac_xy(shape["rect"][:2])
            x1, y1 = frac_xy(shape["rect"][2:])
            self.cx, self.cy = (x0 + x1) / 2, (y0 + y1) / 2
            self.hw, self.hh = (x1 - x0) / 2, (y1 - y0) / 2
            self.s = float(np.sqrt(self.hw * self.hh * 4 / np.pi))
        else:
            self.cx, self.cy = frac_xy(shape["at"])
            r = shape.get("r", 0) * PW if kind == "disc" else look["point"] * CELL[0]
            self.hw = self.hh = None
            self.s = float(max(r, 0.5))
        self.kind = kind
        # the box the light can touch: body + halo reach
        reach = self.s + 4 * self.halo_len()
        ex = (self.hw if kind == "rect" else self.s) + reach
        ey = (self.hh if kind == "rect" else self.s) + reach
        self.x0, self.x1 = int(max(self.cx - ex, 0)), int(min(self.cx + ex + 1, PW))
        self.y0, self.y1 = int(max(self.cy - ey, 0)), int(min(self.cy + ey + 1, PH))
        y, x = np.mgrid[self.y0:self.y1, self.x0:self.x1].astype(np.float32)
        d = self.sdf(x, y)
        L = look
        inside = np.clip(0.5 - d, 0, 1)                                   # body coverage, antialiased
        depth = np.clip(-d, 0, None) / self.s                             # 0 at the edge .. 1 at the center
        # the rim is at least rim_min px wide, or a small lens loses it inside one glyph cell
        rim = max(L["rim"], L["rim_min"] / self.s)
        body = inside * (L["fill"] + (1 - L["fill"]) * np.exp(-depth / rim))
        # the core and the blend: from the center out, the color goes from bleached white back to
        # the body's own color (saturation rising) while the brightness eases down to the body's,
        # over a band look.blend x s wide past the core; both follow the body size
        core_r = max(L["core"] * self.s, CELL[0] / 2)
        band = max(L["blend"] * self.s, CELL[0] / 2)
        r = np.hypot(x - self.cx, y - self.cy)
        u = np.clip((r - core_r) / band, 0, 1)
        near = 1 - u * u * (3 - 2 * u)                                    # 1 in the core .. 0 past the band
        w = near * L["white"]                                             # how far the color is bleached
        col = self.color * (1 - w[..., None]) + w[..., None]
        level = body * L["body"] + near * L["core_gain"]
        halo = np.exp(-np.clip(d, 0, None) / self.halo_len()) * (1 - inside)
        # per strength 1: what the light adds (HDR) and what it replaces
        self.cover = np.maximum(inside, near)[..., None]
        self.paint = level[..., None] * col
        self.glow = halo[..., None] * self.color * L["halo_gain"]
        # sparkle on the glyph cell that holds the center
        cw, ch = CELL
        self.sx = int(min(max(self.cx // cw * cw + cw // 2, 0), PW - 1))
        self.sy = int(min(max(self.cy // ch * ch + ch // 2, 0), PH - 1))

    def halo_len(self):
        return max(self.look["halo"] * self.s, self.look["halo_min"])

    def sdf(self, x, y):
        if self.kind == "rect":
            qx = np.abs(x - self.cx) - self.hw
            qy = np.abs(y - self.cy) - self.hh
            return np.hypot(np.maximum(qx, 0), np.maximum(qy, 0)) + np.minimum(np.maximum(qx, qy), 0)
        return np.hypot(x - self.cx, y - self.cy) - self.s

    def draw(self, f, strength, glow=1.0):
        """Draw at strength (0 off .. 1 full; above 1 brighter). glow scales the halo alone
        (a light's spill reads further in the dark)."""
        if strength <= 0:
            return
        sl = (slice(self.y0, self.y1), slice(self.x0, self.x1))
        k = min(strength, 1.0)
        c = self.cover * k
        f.rgb[sl] = f.rgb[sl] * (1 - c) + self.paint * strength + self.glow * strength * glow
        # the sparkle takes the color at the cell center: the bleached core
        sp = strength * self.look["sparkle"]
        if sp > 0.5:
            f.spark[self.sy, self.sx] = max(f.spark[self.sy, self.sx], sp)
