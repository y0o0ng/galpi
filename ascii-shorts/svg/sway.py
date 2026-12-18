"""Sway in place: part of a still picture bends a few pixels with the wind while its root stays where it is. The picture is warped
with a smooth displacement field that is zero outside the swaying parts' weight map; things in front of them are put back.

    sw = Sway(weight_canopy, weight_grass, cover, period=24.0, cell=24)
    img = sw.apply(img_u8, t, gust)       # img_u8: uint8 (h, w, 3); gust 0..1 (Wind.envelope(t)); returns uint8 (h, w, 3)
    sw.field(t, gust)                      # (dx, dy) in px at the grid nodes, for tests

weight_canopy  float (h, w) 0..1: the blossom mass. Tips move most: the amplitude grows with the row (the lower hanging boughs) and
               with the distance from the trunk side of the picture (`root_x`); at the top of the picture it is almost still.
weight_grass   float (h, w) 0..1: tufts rooted along the wall; the amplitude grows with the height above the root (`grass_base`,
               the lowest row of the tuft in each column), so the root row does not move.
cover          float (h, w) 0..1: what stands in front (pole, lamp arm, block wall): it stays exactly as it is.

The motion is a sum of waves in whole cycles per `period` s (so t = period equals t = 0) that travel across the picture, plus a lean
along +x while a gust blows. Amplitudes are in pixels at full size (AMP_CANOPY 3.4, AMP_GRASS 2.2), a few pixels like the plan says.
Fine detail is moved, not blurred: the warp samples the picture bilinearly on a coarse mesh of `cell` px quads (PIL MESH).
"""
import math

import numpy as np
from PIL import Image

AMP_CANOPY, AMP_GRASS, LEAN_CANOPY, LEAN_GRASS = 3.4, 2.2, 3.0, 2.0


class Sway:
    def __init__(self, weight_canopy, weight_grass, cover, period=24.0, cell=24, root_x=120.0):
        self.h, self.w = weight_canopy.shape
        self.period, self.cell = period, cell
        self.nx, self.ny = self.w // cell + 1, self.h // cell + 1
        xs = np.minimum(np.arange(self.nx) * cell, self.w - 1)
        ys = np.minimum(np.arange(self.ny) * cell, self.h - 1)
        self.X, self.Y = np.meshgrid(xs.astype(np.float32), ys.astype(np.float32))
        wc = _box(weight_canopy, cell)
        wg = _box(weight_grass, cell // 2)
        self.wc = wc[np.ix_(ys, xs)]
        # tips move most: more with the row, more away from the trunk side
        tip = (0.25 + 0.75 * np.clip(self.Y / 700.0, 0, 1) ** 1.3) * (0.55 + 0.45 * np.clip((self.X - root_x) / 900.0, 0, 1))
        self.amp_c = self.wc * tip
        self.amp_g = wg[np.ix_(ys, xs)]
        self.cover = cover

    def field(self, t, gust):
        T = self.period
        ph = 2 * math.pi * t / T
        X, Y = self.X, self.Y
        wave = (0.62 * np.sin(6 * ph - X / 210.0 + Y / 900.0) + 0.38 * np.sin(10 * ph + 1.3 + Y / 330.0 - X / 600.0))
        dx = self.amp_c * (AMP_CANOPY * wave + LEAN_CANOPY * gust * (0.7 + 0.3 * np.sin(12 * ph - X / 250.0)))
        dy = self.amp_c * (0.45 * AMP_CANOPY * np.sin(8 * ph + 0.7 - X / 300.0)) + self.amp_c * 0.8 * gust * np.sin(18 * ph - X / 160.0)
        g = (0.7 * np.sin(12 * ph - X / 90.0) + 0.3 * np.sin(18 * ph + 2.0 + X / 140.0))
        dx = dx + self.amp_g * (AMP_GRASS * g + LEAN_GRASS * gust)
        return dx.astype(np.float32), dy.astype(np.float32)

    def apply(self, img, t, gust):
        dx, dy = self.field(t, gust)
        if not (np.abs(dx).max() > 0.02 or np.abs(dy).max() > 0.02):
            return img
        c = self.cell
        data = []
        for j in range(self.ny - 1):
            for i in range(self.nx - 1):
                x0, y0 = i * c, j * c
                x1, y1 = min(x0 + c, self.w), min(y0 + c, self.h)
                if max(self.amp_c[j, i], self.amp_c[j, i + 1], self.amp_c[j + 1, i], self.amp_c[j + 1, i + 1],
                       self.amp_g[j, i], self.amp_g[j, i + 1], self.amp_g[j + 1, i], self.amp_g[j + 1, i + 1]) <= 1e-3:
                    continue
                q = (x0 + dx[j, i], y0 + dy[j, i], x0 + dx[j + 1, i], y1 + dy[j + 1, i],
                     x1 + dx[j + 1, i + 1], y1 + dy[j + 1, i + 1], x1 + dx[j, i + 1], y0 + dy[j, i + 1])
                data.append(((x0, y0, x1, y1), q))
        src = Image.fromarray(img)
        out = src.copy()
        out2 = src.transform((self.w, self.h), Image.MESH, data, Image.BILINEAR)
        # MESH leaves the cells not listed black: take only the listed cells
        m = Image.new("L", (self.w, self.h), 0)
        from PIL import ImageDraw
        d = ImageDraw.Draw(m)
        for (b, _) in data:
            d.rectangle((b[0], b[1], b[2] - 1, b[3] - 1), fill=255)
        out.paste(out2, (0, 0), m)
        res = np.asarray(out).copy()
        cv = self.cover > 0.5
        res[cv] = img[cv]
        return res


def _box(a, r):
    """A box blur of radius ~r px by two passes of a running mean (cumulative sums), edges replicated."""
    r = max(1, int(r))
    out = a.astype(np.float32)
    for ax in (0, 1):
        for _ in range(2):
            p = np.concatenate([np.repeat(np.take(out, [0], ax), r, ax), out, np.repeat(np.take(out, [-1], ax), r, ax)], ax)
            cs = np.cumsum(p, ax, dtype=np.float64)
            z = np.zeros_like(np.take(cs, [0], ax))
            cs = np.concatenate([z, cs], ax)
            n = out.shape[ax]
            out = ((np.take(cs, np.arange(2 * r + 1, 2 * r + 1 + n), ax) - np.take(cs, np.arange(0, n), ax)) / (2 * r + 1)).astype(np.float32)
    return out
