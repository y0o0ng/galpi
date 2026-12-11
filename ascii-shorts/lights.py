"""Lights for code scenes: one way to draw anything that shines.

A light is its body: a shape (disc, ellipse, rect, point, or any mask), a size, a color and a
strength over time. Everything else follows from the body, through the signed distance d to its edge
(negative inside) and its size s (equivalent radius, px):

  body     the light's own color over its shape. A lens is brightest in a rim along the edge
           (rim width = look.rim x s, at least look.rim_min px); a surface (a lit window, a
           vending machine's front) glows evenly, and may keep its own picture (texture) so what
           is behind the glass stays readable

  core     the body's shape shrunk inward to a whitened center (look.core x s deep from the
           center, at least half a glyph cell), the body's color bleached toward white by
           look.white (a surface only by look.surface_white, so its picture survives)
  blend    past the core, a band look.blend x s wide where saturation and brightness ease from
           the core back to the body, so the two read as one light
  halo     the body's color spilling outside its edge, fading over look.halo x s (at least
           look.halo_min px); a surface spills more faintly (look.surface_halo)
  sparkle  a sparkle glyph on the glyph cell holding a lens's center, as strong as the body
           (a surface has no point to sparkle)

A small body is a point light: its core is one cell and its halo reaches the neighbours,
which reads as a small plus. The look (the fractions above) lives in the preset under
"light", one set per kind of light: "lens" (a signal lamp, a headlight: a bright rim),
"surface" (a lit window: even, keeps its picture, spills faintly) and "orb" (the sun: even,
a soft edge, a strongly whitened core and a wide halo). A look without "rim" glows evenly over its body.
Scenes give only bodies, their kind, where they are and their timing. A light is built once
around its own center and placed when drawn, so it can ride on something that moves.
"""
import numpy as np
from analyze import PW, PH

CELL = (8, 12)                       # glyph cell of the layer code scenes draw on (px)


def in_frame(shape):
    """A shape given in fractions of the frame (x, rx, r, w of its width; y, ry, h of its
    height) -> (shape in px, center in px)."""
    s = dict(shape)
    for k in ("rx", "r", "w"):
        if k in s:
            s[k] = s[k] * PW
    for k in ("ry", "h"):
        if k in s:
            s[k] = s[k] * PH
    if "rect" in s:
        x0, y0, x1, y1 = s.pop("rect")
        s["w"], s["h"] = (x1 - x0) * PW, (y1 - y0) * PH
        at = ((x0 + x1) / 2 * PW, (y0 + y1) / 2 * PH)
    else:
        at = (s["at"][0] * PW, s["at"][1] * PH)
    return s, at


def dilate(m, diag):
    o = m.copy()
    o[1:] |= m[:-1]; o[:-1] |= m[1:]; o[:, 1:] |= m[:, :-1]; o[:, :-1] |= m[:, 1:]
    if diag:
        o[1:, 1:] |= m[:-1, :-1]; o[1:, :-1] |= m[:-1, 1:]; o[:-1, 1:] |= m[1:, :-1]; o[:-1, :-1] |= m[1:, 1:]
    return o


def grow_distance(m, reach):
    """Steps from the True region, out to reach (octagonal: square and cross steps in turn)."""
    d = np.where(m, 0.0, np.inf).astype(np.float32)
    cur = m
    for k in range(1, int(reach) + 1):
        if cur.all():
            break
        nxt = dilate(cur, k % 2 == 0)
        d[nxt & ~cur] = k
        cur = nxt
    return d


def mask_sdf(m, reach):
    """Signed distance to the edge of a mask (negative inside), out to reach px."""
    return np.minimum(grow_distance(m, reach), reach) - 0.5 - np.where(m, grow_distance(~m, reach) - 0.5, 0)


class Light:
    """shape in px: {"shape": "disc", "r"} | {"shape": "ellipse", "rx", "ry"} |
    {"shape": "rect", "w", "h"} | {"shape": "point"} | {"shape": "mask", "mask": bool array}.
    A shape is placed by its center, a mask by its top-left corner. kind: a look in the preset's
    "light" ("lens", "surface", "orb"). color None takes the texture's mean over the body (call
    bake before drawing)."""

    def __init__(self, shape, color, looks, kind="lens"):
        self.look = L = looks[kind]
        self.point = looks["point"]
        self.color = None if color is None else np.array(color, np.float32)
        self.kind = kind = shape["shape"]
        self.flat = "rim" not in L
        if kind == "mask":
            m = np.asarray(shape["mask"], bool)
            inner = grow_distance(~m, max(m.shape))
            depth = float(inner[m].max()) if m.any() else 1.0
            self.ax = self.ay = depth                                     # deepest point: the core's depth
            self.s = depth * 1.3
            reach = 4 * self.halo_len()
            pad = int(reach) + 1
            mp = np.pad(m, pad)
            d = mask_sdf(mp, reach)
            self.ex = self.ey = pad                                       # anchor: the mask's top-left
            self.gh, self.gw = mp.shape
            return self._finish(d)
        if kind == "rect":
            self.ax, self.ay = shape["w"] / 2, shape["h"] / 2
        elif kind == "ellipse":
            self.ax, self.ay = shape["rx"], shape["ry"]
        else:
            r = shape["r"] if kind == "disc" else self.point * CELL[0]
            self.ax = self.ay = max(r, 0.5)
        self.s = float(np.sqrt(self.ax * self.ay * (4 / np.pi if kind == "rect" else 1)))
        # a grid around the center, out to where the halo has faded
        reach = 4 * self.halo_len()
        self.ex, self.ey = int(self.ax + reach) + 1, int(self.ay + reach) + 1
        self.gh, self.gw = 2 * self.ey + 1, 2 * self.ex + 1
        y, x = np.mgrid[-self.ey:self.ey + 1, -self.ex:self.ex + 1].astype(np.float32)
        self._finish(self.sdf(x, y))

    def _finish(self, d):
        L = self.look
        # body coverage: antialiased, or for a soft look (the sun) fading over soft x s at the edge
        inside = np.clip(0.5 - d / max(L.get("soft", 0) * self.s, 1.0), 0, 1)
        if self.flat:
            body = inside * L["body"]
        else:
            # the rim is at least rim_min px wide, or a small lens loses it inside one glyph cell
            depth = np.clip(-d, 0, None) / self.s                         # 0 at the edge .. 1 at the center
            rim = max(L["rim"], L["rim_min"] / self.s)
            body = inside * (L["fill"] + (1 - L["fill"]) * np.exp(-depth / rim)) * L["body"]
        # the core and the blend: the body's shape shrunk inward. From the center out the color
        # goes from bleached white back to the body's own color (saturation rising) while the
        # brightness eases down to the body's, over a band look.blend x s wide past the core;
        # both follow the body size. Distance from the center region = deepest depth + d.
        core_r = max(L["core"] * self.s, CELL[0] / 2)
        band = max(L["blend"] * self.s, CELL[0] / 2)
        u = np.clip((min(self.ax, self.ay) + d - core_r) / band, 0, 1)
        near = 1 - u * u * (3 - 2 * u)                                    # 1 in the core .. 0 past the band
        if self.flat:
            near = near * inside
        self.w = near * L["white"]                                        # how far the color is bleached
        self.level = body + near * L["core_gain"]
        self.halo = np.exp(-np.clip(d, 0, None) / self.halo_len()) * (1 - inside)
        self.inside = inside
        # per strength 1: what the light replaces
        self.cover = np.maximum(inside, near)[..., None]
        if self.color is not None:
            self.bake(None)

    def bake(self, texture, at=(0, 0)):
        """The body's picture: an image, with `at` the image pixel under the light's anchor (a
        mask's top-left, a shape's center). None: a flat color."""
        L, w = self.look, self.w[..., None]
        if texture is None:
            col = self.color
        else:
            gy, gx = np.mgrid[0:self.gh, 0:self.gw]
            ty, tx = gy - self.ey + int(at[1]), gx - self.ex + int(at[0])
            ok = (ty >= 0) & (ty < texture.shape[0]) & (tx >= 0) & (tx < texture.shape[1])
            col = np.zeros((self.gh, self.gw, 3), np.float32)
            col[ok] = texture[ty[ok], tx[ok]]
            if self.color is None:
                wt = self.inside[..., None]
                self.color = (col * wt).sum((0, 1)) / max(wt.sum(), 1e-6)
        self.paint = (self.level[..., None] * (col * (1 - w) + w)).astype(np.float32)
        self.glow = (self.halo[..., None] * self.color * L["halo_gain"]).astype(np.float32)

    def halo_len(self):
        return max(self.look["halo"] * self.s, self.look["halo_min"])

    def sdf(self, x, y):
        if self.kind == "rect":
            qx, qy = np.abs(x) - self.ax, np.abs(y) - self.ay
            return np.hypot(np.maximum(qx, 0), np.maximum(qy, 0)) + np.minimum(np.maximum(qx, qy), 0)
        if self.kind == "ellipse":
            return (np.hypot(x / self.ax, y / self.ay) - 1) * min(self.ax, self.ay)
        return np.hypot(x, y) - self.ax

    def draw(self, f, at, strength, glow=1.0, clip=None, halo_clip=None):
        """Draw with its anchor (a shape's center, a mask's top-left) at `at` (px), at strength
        (0 off .. 1 full; above 1 brighter). glow scales the halo alone (a light's spill reads
        further in the dark). clip (frame-sized, 0..1) limits where the body shows, halo_clip
        where the halo does (the sun behind the horizon)."""
        if strength <= 0:
            return
        cx, cy = int(round(at[0])), int(round(at[1]))
        x0, x1 = max(cx - self.ex, 0), min(cx - self.ex + self.gw, PW)
        y0, y1 = max(cy - self.ey, 0), min(cy - self.ey + self.gh, PH)
        if x1 <= x0 or y1 <= y0:
            return
        g = (slice(y0 - cy + self.ey, y1 - cy + self.ey), slice(x0 - cx + self.ex, x1 - cx + self.ex))
        c, paint, halo = self.cover[g] * min(strength, 1.0), self.paint[g], self.glow[g] * glow
        if clip is not None:
            c, paint = c * clip[y0:y1, x0:x1], paint * clip[y0:y1, x0:x1]
        if halo_clip is not None:
            halo = halo * halo_clip[y0:y1, x0:x1]
        f.rgb[y0:y1, x0:x1] = f.rgb[y0:y1, x0:x1] * (1 - c) + (paint + halo) * strength
        if self.look["sparkle"] <= 0:
            return
        # the sparkle takes the color at its cell's center: the bleached core
        sp = strength * self.look["sparkle"]
        cw, ch = CELL
        sx, sy = cx // cw * cw + cw // 2, cy // ch * ch + ch // 2
        if sp > 0.5 and 0 <= sx < PW and 0 <= sy < PH:
            f.spark[sy, sx] = max(f.spark[sy, sx], sp)
