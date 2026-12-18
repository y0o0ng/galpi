"""The light of the lane through the day: one closed curve L(t) (day -> dusk -> night -> dawn -> day) applied to the day picture, and
three lights that come on and go off on their own (street lamp, upper windows, vending machine), made from the night picture.

    sl = StreetLight(day, night, zones)            # float32 (h, w, 3) 0..1 pictures that line up; zones: see ZONE_BOXES
    sl.plate(L, tint, lamp, windows, vending, cloud_t)   -> float32 (h, w, 3) the lit frame
    sl.gain_small(L, tint, cloud_t)               (h/8, w/8, 3) the ambient multiplier at 1/8 size (for tinting things drawn on top)

How the night picture is taken apart (decompose()): the ambient of the night is the day picture times a smooth, per-channel
ratio (fitted where the night picture is not lit), but never brighter than the night picture itself: `night_amb`. What the night
picture has over that is LIGHT: E = (night - amb) / (1 - amb), a screen-blend layer. It is split by place into three zones: the
vending machine, the windows of the houses (bands at the house rows) and the rest (the street lamp: the bulb, the glow on the
blossoms, the pole, the pool on the carpet). Then

    ambient(L)  = day * ratio^(1-L) * tint * cloud   mixed with night_amb by (1-L)^2     (at L = 0 exactly night_amb)
    frame       = 1 - (1 - ambient) * prod_z (1 - e_z * E_z)                              (screen blend: light never bleaches, and
                                                                                           with all e = 1 at L = 0 it is the night picture)
e_z = how far light z is on (0..1, from the timeline). The lamp breathes by a few percent. L itself is smooth and closed, so the
frame at t = 24 s equals the frame at t = 0.

tint: (dusk, dawn) 0..1 bumps. Dusk multiplies by a warm grey-orange, dawn by a cool pink-blue, at their middles.
cloud_t: a soft band of 6 % lower daylight that drifts across the frame once per loop and only while it is day.
"""
import math

import numpy as np
from PIL import Image

LUM = np.array([0.299, 0.587, 0.114], np.float32)
# zones in frame pixels (x0, y0, x1, y1): the vending machine, the house windows. Everything else that is lit is the lamp.
ZONE_BOXES = {"vending": (100, 840, 290, 1135), "windows": (0, 690, 840, 905)}
DUSK_TINT = np.array([1.10, 0.97, 0.84], np.float32)       # warm grey-orange at the middle of the fall of the light
DAWN_TINT = np.array([1.03, 0.95, 1.08], np.float32)       # cool pink-blue at the middle of the rise
SMALL = 8


def _blur2d(a, sigma):
    r = int(3 * sigma + 1)
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma) ** 2).astype(np.float32)
    k /= k.sum()
    for ax in (0, 1):
        p = np.pad(a, [(r, r) if i == ax else (0, 0) for i in range(a.ndim)], mode="edge")
        n = a.shape[ax]
        a = sum(k[j] * np.take(p, np.arange(j, j + n), ax) for j in range(len(k)))
    return a


def _resize(a, size, how=Image.BILINEAR):
    """float (h, w) or (h, w, 3) to size (w, h) via PIL 'F' images."""
    if a.ndim == 2:
        return np.asarray(Image.fromarray(a.astype(np.float32), "F").resize(size, how))
    return np.stack([_resize(a[..., c], size, how) for c in range(a.shape[2])], -1)


def _small(a):
    """Block mean at 1/SMALL."""
    h, w = a.shape[:2]
    return a.reshape(h // SMALL, SMALL, w // SMALL, SMALL, *a.shape[2:]).mean((1, 3))


def decompose(day, night):
    """-> (ratio_small (h/8, w/8, 3), night_amb (h, w, 3), E (h, w, 3)) as described in the module docstring."""
    sd, sn = _small(day), _small(night)
    ld, ln = sd @ LUM, sn @ LUM
    r0 = float(np.median(ln / (ld + 0.01)))
    valid = (ln < 1.7 * r0 * (ld + 0.01)).astype(np.float32)
    valid = np.minimum(valid, (_blur2d(valid, 1.5) > 0.99).astype(np.float32))        # keep clear of the lit places
    num = np.stack([_blur2d(sn[..., c] * valid, 4) for c in range(3)], -1)
    den = np.stack([_blur2d(sd[..., c] * valid, 4) for c in range(3)], -1)
    wt = _blur2d(valid, 4)[..., None]
    rc = np.where(wt > 0.02, num / (den + 1e-4), r0)
    rc = np.clip(rc, 0.03, 1.0)
    # holes (no valid place nearby) take a coarser fit
    ratio_s = _blur2d(rc, 2)
    ratio = _resize(ratio_s, (day.shape[1], day.shape[0]))
    amb = np.minimum(night, day * ratio)
    e = np.clip((night - amb) / (1.0 - amb + 1e-3), 0, 1)
    # the picture model re-drew the carpet's texture: small differences are not light
    le = e @ LUM
    g = np.clip((le - 0.012) / 0.040, 0, 1)
    e = e * (g * g * (3 - 2 * g))[..., None]
    return ratio_s.astype(np.float32), amb.astype(np.float32), e.astype(np.float32)


def _soft_box(shape, box, feather=10):
    h, w = shape
    x0, y0, x1, y1 = box
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    f = lambda v, a, b: np.clip(np.minimum(v - a, b - v) / feather + 0.5, 0, 1)
    return f(xx, x0, x1) * f(yy, y0, y1)


class StreetLight:
    def __init__(self, day, night, zone_boxes=None):
        self.day, self.night = day.astype(np.float32), night.astype(np.float32)
        self.h, self.w = day.shape[:2]
        self.ratio_s, self.amb_n, e = decompose(self.day, self.night)
        zb = zone_boxes or ZONE_BOXES
        mv = _soft_box((self.h, self.w), zb["vending"])
        mw = _soft_box((self.h, self.w), zb["windows"]) * (1 - mv)
        ml = 1 - mv - mw
        self.E = {"lamp": (e * ml[..., None]).astype(np.float16), "windows": (e * mw[..., None]).astype(np.float16),
                  "vending": (e * mv[..., None]).astype(np.float16)}
        self.dayf = self.day

    def gain_small(self, L, dusk=0.0, dawn=0.0, cloud_t=0.0):
        """Ambient multiplier at 1/8 size (h/8, w/8, 3): ratio^(1-L), the tints and the drifting cloud band."""
        w = 1.0 - L
        g = np.exp(w * np.log(self.ratio_s))
        g = g * (1 + dusk * (DUSK_TINT - 1)) * (1 + dawn * (DAWN_TINT - 1))
        if L > 0.0 and cloud_t is not None:
            hs, ws = self.ratio_s.shape[:2]
            xs = (np.arange(ws, dtype=np.float32) * SMALL) / self.w
            band = 0.5 + 0.5 * np.cos(2 * math.pi * (xs - cloud_t) * 1.0)          # one soft band per loop, moving right
            ys = np.arange(hs, dtype=np.float32)[:, None] / hs
            band = band[None, :] * (0.7 + 0.3 * np.cos(2 * math.pi * (ys + 0.25)))
            g = g * (1 - 0.06 * L * band)[..., None]
        return g.astype(np.float32)

    def plate(self, L, dusk, dawn, lamp, windows, vending, cloud_t=0.0, breath=None):
        w = 1.0 - L
        g = _resize(self.gain_small(L, dusk, dawn, cloud_t), (self.w, self.h))
        amb = self.day * g
        q = w * w
        if q > 0:
            amb = amb * (1 - q) + self.amb_n * q
        np.clip(amb, 0, 1, out=amb)
        rest = 1.0 - amb
        lamp_k = lamp * (1.0 if breath is None else breath)
        for name, k in (("lamp", lamp_k), ("windows", windows), ("vending", vending)):
            if k > 0.002:
                rest *= 1.0 - k * self.E[name].astype(np.float32)
        return 1.0 - rest
