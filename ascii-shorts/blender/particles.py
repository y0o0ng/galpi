"""Reusable motion for the diorama scenes: the one shared wind and animated particle swarms.

Everything is a pure function of the frame number and wraps over LOOP frames: every period divides LOOP, there is no per-frame
random noise (the only randomness is a deterministic per-particle hash fixed at build time), and nothing has a sine of its own:
trees, laundry and particles all read wind().

    wind(f, x, y)            -1..1, the shared gust at frame f at voxel position (x, y); it reaches a place a little later the
                             farther it lies along the wind direction (a gust travels), so the whole scene sways as one weather
    lean(f, x, y)            the wind as a lean: always a little downwind, plus the gust (about -0.4..1)
    Swarm = swarm(kind, count, region, ...)   count particles of a KINDS entry, spawned in region (x0, y0, z0, x1, y1, z1) in
                             voxels; swarm.update(f) poses them. A particle's life is one cycle of its period: it appears (scales
                             up), drifts downwind and falls, tumbles, and scales away again; near the `bounds` it shrinks
                             to nothing so it leaves the block instead of floating over the void.

KINDS (one entry = one new kind of particle). Speeds are in voxels per second; size is the cube's edge in voxels;
shape is the voxel box (x, y, z) it is built from, in units of one particle voxel; emit=True only for glowing kinds (a part that
never glows must have no emission at all, see voxel.material):
    blossom  petal-pink cubes, slow fall, drift downwind, tumbling
    snow     white, slower, little drift, no tumble
    leaf     green and ochre, faster tumble
    spark    warm emissive, rises, short life
Only `blossom` is used by the tram stop; the others are untested entries of the same table.
"""
import math
from voxel import Grid, mesh_object, _hash

LOOP = 576                                       # frames
WIND_DIR = (0.95, 0.31)
DELAY = 0.6                                      # frames of delay per voxel along the wind direction
_TERMS = ((192, 0.55, 0.0), (96, 0.30, 1.3), (64, 0.15, 2.9))   # (period, amplitude, phase); all divide LOOP
for _p, _a, _ph in _TERMS:
    assert LOOP % _p == 0


def wind(f, x=0.0, y=0.0):
    t = f - DELAY * (x * WIND_DIR[0] + y * WIND_DIR[1])
    return sum(a * math.sin(2 * math.pi * t / p + ph) for p, a, ph in _TERMS)


def lean(f, x=0.0, y=0.0, bias=0.3):
    return bias + (1 - bias) * wind(f, x, y)


KINDS = {
    "blossom": dict(shape=(1, 1, 1), size=0.5, colors=["petal", "bl4", "bl2", "petal"], fall=(0.7, 1.2), drift=(1.8, 3.2),
                    gust=3.0, wobble=0.8, tumble=2, periods=(192, 288, 576), life=(0.12, 0.2)),
    "snow": dict(shape=(1, 1, 1), size=0.4, colors=["flw_w", "sig_w"], fall=(0.9, 1.4), drift=(0.3, 0.8),
                 gust=1.5, wobble=0.5, tumble=0, periods=(144, 192, 288), life=(0.08, 0.15)),
    "leaf": dict(shape=(1, 1, 1), size=0.6, colors=["leaf", "leaf2", "cloth_y"], fall=(1.2, 1.8), drift=(2.5, 4.0),
                 gust=4.0, wobble=1.2, tumble=4, periods=(144, 192, 288), life=(0.1, 0.15)),
    "spark": dict(emit=True, shape=(1, 1, 1), size=0.35, colors=["lamp", "t_sign"], fall=(-2.4, -1.4), drift=(0.5, 1.2),
                  gust=1.0, wobble=0.6, tumble=1, periods=(48, 96, 144), life=(0.15, 0.4)),
}


def _smooth(u):
    u = max(0.0, min(1.0, u))
    return u * u * (3 - 2 * u)


class Swarm:
    def __init__(self, items, pal, bounds):
        self.items, self.bounds = items, bounds

    def update(self, f):
        for it in self.items:
            u = (f / it["period"] + it["phase"]) % 1.0
            a, b = it["life"]
            s = _smooth(u / a) * (1 - _smooth((u - (1 - b)) / b))
            x0, y0, z0 = it["spawn"]
            dx = it["drift"] * it["period"] / 24 * u
            gx, gy = WIND_DIR
            w = wind(f, x0 + gx * dx, y0 + gy * dx)
            x = x0 + gx * dx + gx * it["gust"] * w
            y = y0 + gy * dx + gy * it["gust"] * w + it["wob"] * math.sin(2 * math.pi * u * it["wobn"] + it["wobp"]) * it["wobble"]
            z = z0 - it["fall"] * it["period"] / 24 * u
            if self.bounds:
                bx0, bx1, by0, by1 = self.bounds
                s *= _smooth((x - bx0) / 5) * _smooth((bx1 - x) / 5) * _smooth((y - by0) / 5) * _smooth((by1 - y) / 5)
            ob = it["ob"]
            s = max(s, 1e-4)                  # never hidden: toggling visibility makes the renderer's noise pattern jump between frames
            ob.location = (x * it["voxel"], y * it["voxel"], z * it["voxel"])
            ob.scale = (s, s, s)
            ob.rotation_euler = (u * it["tumble"] * 2 * math.pi, u * it["tumble"] * math.pi * 1.0, 0.0)


def swarm(kind, count, region, pal, seed=1, voxel=0.1, pass_index=8, bounds=None, name=None):
    """`count` particles of KINDS[kind] spawning in region (x0, y0, z0, x1, y1, z1) voxels; bounds (xmin, xmax, ymin, ymax) in voxels."""
    k = KINDS[kind]
    items = []
    for i in range(count):
        h = lambda j: _hash(i, j, 0, seed * 131 + 7)
        spawn = (region[0] + h(1) * (region[3] - region[0]), region[1] + h(2) * (region[4] - region[1]),
                 region[2] + h(3) * (region[5] - region[2]))
        lerp = lambda r, t: r[0] + (r[1] - r[0]) * t
        shape = k["shape"]
        g = Grid(pal, shape)
        g.box(0, 0, 0, shape[0], shape[1], shape[2], k["colors"][int(h(4) * len(k["colors"])) % len(k["colors"])])
        size = k["size"] * (0.8 + 0.4 * h(5))
        ob = mesh_object(f"{name or kind}{i}", g, pal, (0, 0, 0), voxel * size, pass_index,
                         pivot=(shape[0] / 2, shape[1] / 2, shape[2] / 2), jitter=0, emit=k.get("emit", False))
        ob.visible_shadow = False
        items.append(dict(ob=ob, spawn=spawn, period=k["periods"][int(h(6) * len(k["periods"])) % len(k["periods"])],
                          phase=h(7), fall=lerp(k["fall"], h(8)), drift=lerp(k["drift"], h(9)), gust=k["gust"], wobble=k["wobble"],
                          wob=1.0, wobn=1 + int(h(10) * 3), wobp=h(11) * 6.28, tumble=k["tumble"] * (0.5 + h(12)),
                          life=k["life"], voxel=voxel))
    for it in items:
        assert LOOP % it["period"] == 0
    return Swarm(items, pal, bounds)
