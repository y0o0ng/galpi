"""Parametric voxel parts for the diorama scenes. Every builder returns a Grid (or a list of named
Grids) in its own local coordinates; the scene places each at an integer voxel offset.

Voxel = 0.25 m: a person is 7 voxels tall, a tram about 10, a house wall 8.
"""
import math, random
import numpy as np
from voxel import Pal, Grid, _hash

PAL = Pal({
    # ground
    "grass": "#6f8f4f", "grass2": "#5f8247", "grass3": "#7a9a55", "flw_w": "#e8e4d6", "flw_y": "#d9b84a",
    "dirt1": "#7a5640", "dirt2": "#634634", "dirt3": "#4d382b", "rock": "#77716a", "rock2": "#5e5a56",
    "pave": "#8d8981", "pave2": "#7f7b74", "pave_s": "#6c6862", "plat": "#a29d91", "plat2": "#948f84",
    "plat_side": "#7d796f", "plat_edge": "#c4a64a", "gravel": "#78726b", "gravel2": "#6e6963", "gravel3": "#7f7971",
    "wall": "#8a857b", "wall2": "#777267", "wall_top": "#9a9488", "asph": "#4f4e52", "asph2": "#58575b", "stripe": "#d8d4c8",
    "steps": "#9c978c", "steps2": "#8a8579",
    # track
    "sleeper": "#5b4331", "rail": "#a2a8b0", "rail_dark": "#6b7078",
    # tram
    "t_green": ("#00b546", 0.15), "t_green2": ("#009038", 0.12), "t_cream": "#efe3bb", "t_cream2": "#c4b88c", "t_stripe": "#e0753a",
    "t_roof": "#8f9a8e", "t_roof2": "#6e7a70", "t_under": "#2b2c33", "t_wheel": "#1c1d22", "t_glass": ("#ff9020", 1.9),
    "t_interior": ("#f08428", 1.0), "t_front_glass": ("#bcd2de", 0.5), "t_head": ("#fff2c8", 10.0), "t_sign": ("#ffb347", 5.0),
    "t_red": ("#e03a2c", 3.0), "t_door": "#06893f", "t_door_glass": ("#ff9020", 1.8), "t_pan": "#35363c",
    # furniture / props
    "iron": "#34363c", "iron2": "#4a4d55", "lamp": ("#ffd48a", 9.0), "pole": "#6d5440", "pole2": "#58432f", "wire": "#1f2026",
    "ins": "#8fb0a8", "sig_w": "#dcdcd6", "sig_b": "#2a2a2e", "sig_red": ("#ff3a22", 7.0), "sig_off": "#4a1d18", "sig_sign": "#e8e4da",
    "wood": "#8a6642", "wood2": "#6f4f33", "wood3": "#a47d52", "vend": "#2b6bb0", "vend2": "#1f4f86",
    "vend_glow": ("#cfe8ff", 4.2), "vend_c1": ("#ff6a4a", 3.0), "vend_c2": ("#7de0a0", 3.0), "vend_c3": ("#ffd24a", 3.0),
    "post": "#c4372c", "post2": "#8f2a22", "bin": "#4f6a52", "crate": "#a98152", "pot": "#b5654a", "plant": "#5f8c4a",
    "sign_g": "#2f7f58", "sign_w": "#ece8da", "cat": "#d8914a", "fence": "#cfc8b5",
    # people
    "skin1": "#e3b48c", "skin2": "#c48a64", "skin3": "#f0c9a6", "hair_k": "#2a2220", "hair_b": "#6b4a2f", "hair_y": "#d6b36a",
    "coat_navy": "#2f3f73", "coat_mus": "#d1a02f", "coat_red": "#a63f50", "shirt_w": "#ece7da", "pants_d": "#2c2e38",
    "pants_t": "#4b6a6e", "pants_b": "#6a5a48", "skirt": "#394a63", "bag": "#7a4a2a", "scarf": "#d96a4a", "hat": "#3a3340",
    "shoe": "#241f1d",
    # trees and houses
    "bark": "#5b4333", "bark2": "#463426", "bl1": "#ee9fb6", "bl2": "#f6bccb", "bl3": "#dc839f", "bl4": "#fbd9e1",
    "bl_dark": "#a85a76", "leaf": "#6a8f4c", "leaf2": "#557a3d", "petal": "#f4c3d0",
    "plaster": "#dccfb6", "plaster2": "#c8b99d", "w_plank": "#7e5d41", "w_plank2": "#6c4e36", "base": "#7d786f",
    "roof_a": "#6a7a86", "roof_b": "#5c6b77", "roof_c": "#74848f", "chim": "#8a5a48", "win": ("#ffb454", 3.0),
    "win_off": "#3a465e", "frame": "#b9a98c", "door": "#6b3f30", "shutter": "#4d6b5a",
    # sky
    "star": ("#dfe8ff", 3.5), "moon": ("#eef2ff", 5.0), "moon2": ("#c9d3f0", 3.5),
    # town: more wall and roof colours, balcony laundry
    "wall_pk": "#d9a89a", "wall_ye": "#d8c27a", "wall_bl": "#8fa9b8", "wall_mi": "#a9c4a8", "wall_wh": "#e4ddd0",
    "roof_r": "#b05a4a", "roof_r2": "#98493c", "roof_g": "#5c7a6a", "roof_g2": "#4c6a5a",
    "cloth_w": "#ece8e0", "cloth_r": "#e0584c", "cloth_b": "#4c8fe0", "cloth_y": "#ecc84c", "rail_b": "#3a3d44",
})


def noise(x, y, seed, scale):
    """Cheap smooth value noise 0..1."""
    xs, ys = x / scale, y / scale
    x0, y0 = int(math.floor(xs)), int(math.floor(ys))
    fx, fy = xs - x0, ys - y0
    fx, fy = fx * fx * (3 - 2 * fx), fy * fy * (3 - 2 * fy)
    h = lambda i, j: _hash(i, j, 0, seed)
    return (h(x0, y0) * (1 - fx) + h(x0 + 1, y0) * fx) * (1 - fy) + (h(x0, y0 + 1) * (1 - fx) + h(x0 + 1, y0 + 1) * fx) * fy


# ------------------------------------------------------------------ ground

def ground(size, zmin, top, top_mat, sub_mat, wall_cols=None, seed=3, taper=24, deep=18):
    """The floating block: columns from a rocky underside up to top[x, y] (first empty z), coloured by
    depth below the surface: the surface material, a sub layer, then dirt strata with stones. The
    underside steps inward like an upside-down pyramid. Returns (grid, z of its index 0)."""
    sx, sy = size
    zmax = int(top.max())
    g = Grid(PAL, (sx, sy, zmax - zmin))
    for x in range(sx):
        for y in range(sy):
            d = min(x, sx - 1 - x, y, sy - 1 - y)
            depth = 4 + deep * min(d / taper, 1.0) ** 1.2 + (noise(x, y, seed, 4) - 0.5) * 3
            bot = -int(round(depth))
            T = int(top[x, y])
            for z in range(max(bot, zmin), T):
                dd = T - 1 - z
                if dd == 0:
                    c = top_mat[x][y]
                elif dd == 1:
                    c = sub_mat[x][y]
                elif dd < 4:
                    c = "dirt1"
                elif dd < 8:
                    c = "dirt2"
                else:
                    c = "dirt3"
                if dd >= 2 and _hash(x, y, z, seed) > 0.9:
                    c = "rock" if _hash(z, x, y, seed) > 0.5 else "rock2"
                if wall_cols is not None and wall_cols(x, y, z) is not None:
                    c = wall_cols(x, y, z)
                g.a[x, y, z - zmin] = PAL[c]
    return g, zmin


# ------------------------------------------------------------------ track

def rails(length, y_rails=(1, 5), width=7, skip=()):
    """Sleepers (z 0) and two rails (z 1) along x; `skip` is a list of (x0, x1) left bare (a crossing)."""
    g = Grid(PAL, (length, width, 2))
    for x in range(length):
        if any(a <= x < b for a, b in skip):
            continue
        if x % 3 == 0:
            g.box(x, 0, 0, x + 1, width, 1, "sleeper")
        for y in y_rails:
            g.set(x, y, 1, "rail")
    return g


# ------------------------------------------------------------------ tram

TRAM_LEN = 36
TRAM_DOORS = [(5, 9), (16, 20), (27, 31)]       # 4 wide: a person (4 wide) passes
_GAPS = [(1, 5), (9, 16), (20, 27), (31, 34)]


def _split(spans, n=4):
    """Window spans cut into panes of at most n voxels with a one-voxel pillar between."""
    out = []
    for a, b in spans:
        k = -(-(b - a) // (n + 1))
        w = (b - a - (k - 1)) / k
        x = a
        for i in range(k):
            e = a + round((i + 1) * w + i)
            out.append((x, min(e, b)))
            x = e + 1
    return out


TRAM_WINDOWS = _split(_GAPS)


def tram(open_door=1, animated=False):
    """A two-tone green and cream tram, 36 x 7 x 16 voxels, front toward +x. Returns a dict of grids
    sharing one coordinate frame: body, glass, doors (one grid per door), lights, pantograph, bogies. animated=True:
    door `open_door` is a doorway (2 deep, lit back wall, no sill) closed by two sliding leaves, returned as
    "leaves" = (left, right); its entry in "doors" is None."""
    L, W, H = TRAM_LEN, 7, 16
    body, glass, light, pan, under = (Grid(PAL, (L, W, H)) for _ in range(5))
    z0 = 3
    body.box(0, 0, z0, L, W, z0 + 11, "t_green")                      # the whole side is green, z 3..13
    body.box(0, 0, z0, L, W, z0 + 1, "t_green2")                      # a darker skirt
    body.box(0, 0, z0 + 4, L, W, z0 + 5, "t_stripe")                  # one thin stripe
    body.box(0, 0, z0 + 10, L, W, z0 + 11, "t_cream")                 # the cream is only the rain rail under the roof
    body.box(0, 0, z0 + 11, L, W, z0 + 12, "t_roof")                  # roof z 14
    body.box(1, 1, z0 + 12, L - 1, W - 1, z0 + 13, "t_roof2")        # rounded roof step z 15
    for x in range(3, L - 3, 6):                                      # roof boxes
        body.box(x, 2, z0 + 13, x + 3, W - 2, z0 + 14, "t_roof")
    under.box(2, 1, 1, L - 2, W - 1, z0, "t_under")                   # undercarriage and bogies
    for bx in (3, L - 7):
        under.box(bx, 0, 1, bx + 5, W, 3, "t_wheel")
        under.box(bx + 1, 0, 2, bx + 4, W, 3, "t_under")
    # windows on the -y wall (y = 0): glass carved from the body, lit from inside
    wz0, wz1 = z0 + 6, z0 + 9
    for a, b in TRAM_WINDOWS:
        body.box(a, 0, wz0, b, 1, wz1, 0)
        glass.box(a, 0, wz0, b, 1, wz1, "t_glass")
        body.box(a, 1, wz0, b, 2, wz1, "t_interior")
        body.box(a, W - 1, wz0, b, W, wz1, 0); glass.box(a, W - 1, wz0, b, W, wz1, "t_glass")
    doors = []
    for k, (a, b) in enumerate(TRAM_DOORS):
        d = Grid(PAL, (L, W, H))
        body.box(a, 0, z0, b, 1, z0 + 10, 0)
        if k == open_door:
            body.box(a, 1, z0, b, 2, z0 + 10, 0)
        if k == open_door and animated:
            body.box(a, 2, z0, b, 3, z0 + 9, "t_interior")
            body.box(a, 1, z0 + 9, b, 2, z0 + 10, "t_cream2")
            leaves = []
            for lo, hi in ((a, a + 2), (a + 2, b)):
                lf = Grid(PAL, (L, W, H))
                lf.box(lo, 0, z0, hi, 1, z0 + 6, "t_door")
                lf.box(lo, 0, z0 + 6, hi, 1, z0 + 9, "t_door_glass")
                lf.box(lo, 0, z0 + 9, hi, 1, z0 + 10, "t_door")
                sc = hi - 1 if lo == a else lo
                lf.box(sc, 0, z0, sc + 1, 1, z0 + 6, "t_green2")
                leaves.append(lf)
            doors.append(None)
            continue
        if k == open_door:
            # open: the doorway shows the lit interior; the leaves slid aside outside the wall
            body.box(a, 2, z0, b, 3, z0 + 9, "t_interior")
            body.box(a, 1, z0, b, 2, z0 + 1, "t_cream2")
            body.box(a, 1, z0 + 9, b, 2, z0 + 10, "t_cream2")
            d.box(a - 1, 0, z0, a, 1, z0 + 9, "t_door"); d.box(b, 0, z0, b + 1, 1, z0 + 9, "t_door")
            light.box(a, 1, z0 + 1, b, 2, z0 + 9, 0)
        else:
            d.box(a, 0, z0, b, 1, z0 + 6, "t_door")
            d.box(a, 0, z0 + 6, b, 1, z0 + 9, "t_door_glass")
            d.box(a, 0, z0 + 9, b, 1, z0 + 10, "t_door")
            d.box(a + 1, 0, z0, a + 2, 1, z0 + 6, "t_green2")
        doors.append(d)
    # front (+x): windscreen, headlights, destination sign, number lights
    body.box(L - 1, 1, z0 + 6, L, W - 1, z0 + 10, "t_front_glass")
    body.box(L - 1, W // 2, z0 + 6, L, W // 2 + 1, z0 + 10, "t_cream2")
    light.box(L - 1, 1, z0 + 1, L, 2, z0 + 3, "t_head"); light.box(L - 1, W - 2, z0 + 1, L, W - 1, z0 + 3, "t_head")
    light.box(L - 1, 2, z0 + 10, L, W - 2, z0 + 11, "t_sign")
    light.box(L - 1, 1, z0 + 4, L, 2, z0 + 5, "t_red"); light.box(L - 1, W - 2, z0 + 4, L, W - 1, z0 + 5, "t_red")
    # pantograph on the roof
    px = L // 2 - 2
    pan.box(px, 3, z0 + 13, px + 4, 4, z0 + 14, "t_pan")
    for i in range(4):
        pan.set(px + 1 + (i // 2), 3, z0 + 14 + i, "t_pan")
    pan.box(px, 3, z0 + 17, px + 4, 4, z0 + 18, "t_pan")
    out = {"body": body, "glass": glass, "light": light, "pantograph": pan, "under": under, "doors": doors}
    if animated:
        out["leaves"] = tuple(leaves)
    return out


# ------------------------------------------------------------------ small things

def lamp_post(h=13, arm=2):
    """Iron post with a short arm toward +y at the top and a glowing head. Returns (grid, head voxel)."""
    g = Grid(PAL, (6, 6, h + 3))
    g.box(1, 1, 0, 3, 3, 1, "iron2")
    g.box(1, 1, 1, 2, 2, h, "iron")
    g.box(1, 1, h, 2, 1 + arm + 1, h + 1, "iron")
    hx, hy, hz = 1, 1 + arm + 1, h
    g.box(hx - 1, hy - 1, hz - 1, hx + 2, hy + 1, hz, "iron")
    g.box(hx - 1, hy - 1, hz - 2, hx + 2, hy + 1, hz - 1, "lamp")
    return g, (hx + 0.5, hy, hz - 2)


def signal(h=14, lamps=True):
    """Crossing signal: banded pole, a crossbuck sign, a bar with two red lamps leaning over the track
    (toward +y)."""
    g = Grid(PAL, (9, 9, h + 3))
    g.box(1, 1, 0, 3, 3, 1, "iron2")
    for z in range(1, h):
        g.set(1, 1, z, "sig_b" if (z // 2) % 2 else "sig_w")
    g.box(0, 1, h - 5, 3, 2, h - 4, "sig_w")
    for i in range(5):                                          # crossbuck
        g.set(i, 0, h - 8 + i, "sig_sign"); g.set(i, 0, h - 4 - i, "sig_sign")
    g.box(1, 1, h - 3, 2, 6, h - 2, "sig_b")
    g.box(1, 4, h - 2, 2, 6, h - 1, "sig_b")
    if lamps:
        g.set(1, 5, h - 3, "sig_red"); g.set(1, 3, h - 3, "sig_red")
    g.set(1, 1, h, "iron")
    return g, (1.5, 4.0, h - 3)          # the lamps sit at (1, 5, h - 3) and (1, 3, h - 3)


def vending(front="-y"):
    """Glowing drinks machine 4 x 3 x 8; the lit front faces -y."""
    g = Grid(PAL, (4, 3, 8))
    g.box(0, 0, 0, 4, 3, 8, "vend2")
    g.box(0, 0, 1, 4, 1, 8, "vend")
    g.box(0, 0, 0, 4, 1, 1, "iron")
    g.box(0, 0, 2, 3, 1, 7, "vend_glow")
    cols = ["vend_c1", "vend_c2", "vend_c3"]
    for r, z in enumerate((3, 5)):
        for x in range(3):
            g.set(x, 0, z, cols[(x + r) % 3])
    g.set(3, 0, 5, "vend_c3"); g.set(3, 0, 3, "iron")
    g.box(0, 0, 7, 4, 1, 8, "vend2")
    return g


def post_box():
    g = Grid(PAL, (3, 3, 6))
    g.box(0, 0, 0, 3, 3, 1, "post2")
    g.box(0, 0, 1, 3, 3, 5, "post")
    g.box(0, 0, 5, 3, 3, 6, "post2")
    g.set(1, 0, 4, "iron")
    return g


def bench(length=6, facing="-y"):
    g = Grid(PAL, (length, 3, 4))
    for x in (0, length - 1):
        g.box(x, 0, 0, x + 1, 3, 2, "iron")
    g.box(0, 0, 2, length, 3, 3, "wood")
    g.box(0, 2, 3, length, 3, 4, "wood2")
    g.box(0, 2, 2, length, 3, 3, "wood2")
    return g


def bin_(): 
    g = Grid(PAL, (2, 2, 3)); g.box(0, 0, 0, 2, 2, 3, "bin"); g.box(0, 0, 2, 2, 2, 3, "iron2"); return g


def crates():
    g = Grid(PAL, (5, 3, 4))
    g.box(0, 0, 0, 3, 3, 2, "crate"); g.box(3, 0, 0, 5, 2, 2, "wood3"); g.box(0, 0, 2, 2, 2, 4, "wood3")
    return g


def pots(n=3, seed=2):
    g = Grid(PAL, (n * 3, 2, 4))
    r = random.Random(seed)
    for i in range(n):
        g.box(i * 3, 0, 0, i * 3 + 2, 2, 1, "pot")
        g.box(i * 3, 0, 1, i * 3 + 2, 2, 3, "plant")
        for _ in range(2):
            g.set(i * 3 + r.randint(0, 1), r.randint(0, 1), 3, r.choice(["bl2", "flw_w", "bl1"]))
    return g


def bicycle():
    """A bicycle leaning on its side, seen along x: two wheels, a frame, a saddle and handlebars. 6 x 1 x 4 voxels."""
    g = Grid(PAL, (6, 1, 4))
    for x in (0, 4):
        g.set(x, 0, 0, "iron"); g.set(x + 1, 0, 0, "iron"); g.set(x, 0, 1, "iron2"); g.set(x + 1, 0, 1, "iron2")
    g.box(1, 0, 1, 5, 1, 2, "post")
    g.set(1, 0, 2, "post"); g.set(1, 0, 3, "wood2"); g.set(4, 0, 2, "iron"); g.set(4, 0, 3, "iron")
    return g


def laundry(w=7, seed=1, split=False):
    """Two posts and a line with washing hung across, along x. w x 1 x 6 voxels."""
    r = random.Random(seed)
    g = Grid(PAL, (w, 1, 6))
    cl = Grid(PAL, (w, 1, 6))
    for x in (0, w - 1):
        g.box(x, 0, 0, x + 1, 1, 5, "pole2")
    g.box(0, 0, 5, w, 1, 6, "wire")
    x = 1
    while x < w - 1:
        n = r.choice([1, 2])
        (cl if split else g).box(x, 0, 2 if r.random() < 0.5 else 3, min(x + n, w - 1), 1, 5, r.choice(["cloth_w", "cloth_r", "cloth_b", "cloth_y", "cloth_w"]))
        x += n + 1
    return (g, cl) if split else g


def planter(w=6, d=3, seed=1):
    """A wooden bed of soil with rows of plants and a few flowers. w x d x 3 voxels."""
    r = random.Random(seed)
    g = Grid(PAL, (w, d, 3))
    g.box(0, 0, 0, w, d, 1, "wood2")
    g.box(1, 1, 0, w - 1, d - 1, 1, "dirt2")
    for x in range(1, w - 1):
        for y in range(1, d - 1):
            g.box(x, y, 1, x + 1, y + 1, 2, "plant" if r.random() < 0.8 else "leaf2")
            if r.random() < 0.3:
                g.set(x, y, 2, r.choice(["flw_w", "flw_y", "bl2", "cloth_r"]))
    return g


def stop_sign():
    g = Grid(PAL, (4, 2, 11))
    g.box(1, 0, 0, 2, 1, 10, "iron")
    g.box(0, 0, 8, 4, 1, 11, "sign_g")
    g.box(1, 0, 9, 3, 1, 10, "sign_w")
    return g


def cat():
    g = Grid(PAL, (4, 2, 2))
    g.box(0, 0, 0, 3, 1, 1, "cat"); g.box(3, 0, 0, 4, 1, 2, "cat"); g.set(0, 1, 1, "cat"); g.set(3, 0, 1, "cat")
    return g


def pole(h=26, arm_y=True):
    """Wooden utility pole with a crossarm, insulators and a transformer; returns (grid, wire top voxel)."""
    g = Grid(PAL, (7, 7, h + 2))
    g.box(2, 2, 0, 4, 4, h, "pole")
    g.box(3, 2, 0, 4, 4, h, "pole2")
    g.box(0, 3, h - 3, 7, 4, h - 2, "pole2")
    for x in (0, 3, 6):
        g.set(x, 3, h - 2, "ins")
    g.box(2, 2, h - 12, 4, 4, h - 8, "iron2")                  # transformer
    g.set(3, 3, h - 6, "iron")
    return g, (3.5, 3.5, h - 1.5)


def wire(p0, p1, sag=3.0, thick=1):
    """A sagging wire between two world voxel points: returns (grid, offset) holding it."""
    p0, p1 = np.array(p0, float), np.array(p1, float)
    n = int(np.abs(p1 - p0).max() * 2) + 2
    pts = []
    for i in range(n + 1):
        t = i / n
        p = p0 + (p1 - p0) * t
        p[2] -= sag * 4 * t * (1 - t)
        pts.append(np.floor(p).astype(int))
    pts = np.array(pts)
    lo, hi = pts.min(0), pts.max(0) + 1
    g = Grid(PAL, tuple(hi - lo))
    for p in pts:
        g.set(*(p - lo), "wire")
    return g, tuple(lo)


# ------------------------------------------------------------------ people

def person(coat, pants, hair, skin="skin1", pose="stand", extra=None, long_coat=False):
    """A person 4 wide, 2 deep, 7 tall facing +y (rotate for others). Legs 2, body 3, head 2. Poses:
    stand, step (one foot forward and up), wait (arms in)."""
    g = Grid(PAL, (6, 5, 8))
    ox, oy = 1, 1
    # legs
    if pose == "step":
        g.box(ox + 1, oy, 0, ox + 2, oy + 2, 2, pants)
        g.box(ox + 2, oy + 1, 1, ox + 3, oy + 3, 3, pants)
        g.set(ox + 2, oy + 3, 1, "shoe"); g.set(ox + 1, oy + 1, 0, "shoe")
    else:
        g.box(ox + 1, oy, 0, ox + 2, oy + 2, 2, pants)
        g.box(ox + 2, oy, 0, ox + 3, oy + 2, 2, pants)
        g.set(ox + 1, oy + 1, 0, "shoe"); g.set(ox + 2, oy + 1, 0, "shoe")
    if long_coat:
        g.box(ox + 1, oy, 1, ox + 3, oy + 2, 2, coat)
    # torso and arms
    g.box(ox, oy, 2, ox + 4, oy + 2, 5, coat)
    if pose == "step":
        g.box(ox, oy, 2, ox + 1, oy + 2, 4, coat)
    if pose != "step":
        g.set(ox, oy + 1, 2, skin)
    g.set(ox + 3, oy + 1, 2, skin)
    # head with hair
    g.box(ox + 1, oy, 5, ox + 3, oy + 2, 7, skin)
    g.box(ox + 1, oy, 6, ox + 3, oy + 1, 7, hair)            # back of the head (-y side)
    g.box(ox + 1, oy, 7, ox + 3, oy + 2, 8, hair)            # top
    g.set(ox + 1, oy + 1, 6, hair)
    if extra == "bag":
        g.box(ox, oy - 1, 3, ox + 2, oy, 5, "bag")
    if extra == "scarf":
        g.box(ox + 1, oy, 5, ox + 3, oy + 2, 6, "scarf")
    if extra == "hat":
        g.box(ox, oy, 7, ox + 4, oy + 2, 8, "hat")
    if extra == "pack":
        g.box(ox + 1, oy - 1, 3, ox + 3, oy, 6, "bag")
    return g


def walker(coat, pants, hair, skin="skin1", pose="stand", extra=None, long_coat=False, facing="+y"):
    """A person for walking, in a square 6 x 6 x 8 footprint centred on (3, 3) so every facing keeps the same pivot.
    pose: stand, wa (left leg and right arm forward), wb (the other way). facing: +y, -x, -y, +x."""
    g = Grid(PAL, (6, 6, 8))
    ox, oy = 1, 2
    if pose == "stand":
        g.box(ox + 1, oy, 0, ox + 2, oy + 2, 2, pants); g.box(ox + 2, oy, 0, ox + 3, oy + 2, 2, pants)
        g.set(ox + 1, oy + 1, 0, "shoe"); g.set(ox + 2, oy + 1, 0, "shoe")
    else:
        fwd, back = (ox + 1, ox + 2) if pose == "wa" else (ox + 2, ox + 1)
        g.box(fwd, oy + 1, 0, fwd + 1, oy + 3, 2, pants); g.set(fwd, oy + 2, 0, "shoe")
        g.box(back, oy - 1, 1, back + 1, oy + 1, 2, pants); g.set(back, oy - 1, 1, "shoe")
        g.box(back, oy, 0, back + 1, oy + 1, 1, pants)
    if long_coat:
        g.box(ox + 1, oy, 1, ox + 3, oy + 2, 2, coat)
    g.box(ox, oy, 2, ox + 4, oy + 2, 5, coat)
    if pose == "stand":
        g.set(ox, oy + 1, 2, skin); g.set(ox + 3, oy + 1, 2, skin)
    else:
        lf = pose == "wa"                      # left hand (x = ox) forward in wa, the right hand back
        g.set(ox, oy + 2 if lf else oy - 1, 2, skin); g.set(ox + 3, oy - 1 if lf else oy + 2, 2, skin)
    g.box(ox + 1, oy, 5, ox + 3, oy + 2, 7, skin)
    g.box(ox + 1, oy, 6, ox + 3, oy + 1, 7, hair)
    g.box(ox + 1, oy, 7, ox + 3, oy + 2, 8, hair)
    g.set(ox + 1, oy + 1, 6, hair)
    if extra == "bag":
        g.box(ox, oy - 1, 3, ox + 2, oy, 5, "bag")
    if extra == "scarf":
        g.box(ox + 1, oy, 5, ox + 3, oy + 2, 6, "scarf")
    if extra == "hat":
        g.box(ox, oy, 7, ox + 4, oy + 2, 8, "hat")
    if extra == "pack":
        g.box(ox + 1, oy - 1, 3, ox + 3, oy, 6, "bag")
    return g.rot90({"+y": 0, "-x": 1, "-y": 2, "+x": 3}[facing])


# ------------------------------------------------------------------ covers at the block's ends

def rock_mass(L, D, H, hole=None, seed=7, profile=None):
    """A stone outcrop L x D x H with a grassy top, built to hide things that pass behind or through it. `hole` is a list of
    (z0, z1, y0, y1) boxes carved through the whole length along x (a tunnel, stepped to an arch); the portal at the +x end gets a
    light rim of dressed stone. `profile(x, y)` gives a column's height (default H), to round the outcrop's edges."""
    g = Grid(PAL, (L, D, H))
    for x in range(L):
        for y in range(D):
            for z in range(profile(x, y) if profile else H):
                top = (profile(x, y) if profile else H) - 1
                c = "wall" if (x // 3 + y // 3 + z // 2) % 2 else "wall2"
                h = _hash(x, y, z, seed)
                if h > 0.92:
                    c = "rock" if h > 0.96 else "rock2"
                if z == top:
                    c = ("grass", "grass2", "grass3")[int(h * 3) % 3]
                elif z == top - 1:
                    c = "dirt1" if h > 0.5 else "wall_top"
                g.a[x, y, z] = PAL[c]
    for z0, z1, y0, y1 in hole or ():
        g.box(0, y0, z0, L, y1, z1, 0)
    if hole:
        rim = np.zeros((D, H), bool)
        for z0, z1, y0, y1 in hole:
            rim[max(y0 - 1, 0):y1 + 1, max(z0 - 1, 0):z1 + 1] = True
        for y in range(D):
            for z in range(H - 2):
                if rim[y, z] and g.a[L - 1, y, z]:
                    g.a[L - 1, y, z] = PAL["wall_top"]
    return g


def hut(L=4, D=12, wall_h=8, wall="plaster2", roof=("roof_r", "roof_r2")):
    """A small lodge L x D, its long side along y, a gable roof along y; lit windows on the -y and +x faces and a door on +x."""
    H = wall_h + 5
    g = Grid(PAL, (L, D, H))
    g.box(0, 0, 0, L, D, 1, "base")
    g.box(0, 0, 1, L, D, wall_h, wall)
    g.box(0, 0, wall_h, L, D, wall_h + 1, roof[0])
    g.box(1, 0, wall_h + 1, L - 1, D, wall_h + 2, roof[1])
    g.box(1, 0, wall_h + 2, L - 1, D, wall_h + 3, roof[0])
    g.box(1, D - 4, wall_h + 3, L - 1, D - 2, wall_h + 5, "chim")
    wz = (3, 6)
    g.box(1, 0, wz[0], L - 1, 1, wz[1], "win")
    for a in (2, 8):
        g.box(L - 1, a, wz[0], L, a + 2, wz[1], "win")
    g.box(L - 1, 5, 1, L, 7, 5, "door")
    return g


# ------------------------------------------------------------------ houses

def house(w, d, wall_h, roof_h, wall="plaster", roof=("roof_a", "roof_b"), win_cols=(), lit=None, seed=1, two_floors=False, door_x=None, lit_p=0.7, toggle=None, panes=None):
    """A house front: walls w x d x wall_h, a gable roof (ridge along x) of tiles, windows in the -y wall
    and in the +x wall (`lit` is a set of window indices that glow), a door, a chimney. Returns the grid
    (size w+2, d+2, wall_h + roof_h + 4); the walls start at (1, 1, 0)."""
    r = random.Random(seed)
    g = Grid(PAL, (w + 2, d + 2, wall_h + roof_h + 5))
    g.box(1, 1, 0, 1 + w, 1 + d, 1, "base")
    g.box(1, 1, 1, 1 + w, 1 + d, wall_h, wall)
    if wall == "w_plank":
        for z in range(1, wall_h, 2):
            g.box(1, 1, z, 1 + w, 1 + d, z + 1, "w_plank2")
    # roof: layers of tiles stepping in from the eaves (overhang one voxel on all sides)
    half = (d + 2) / 2
    for k in range(roof_h):
        inset = int(round(k * half / roof_h))
        y0, y1 = inset, d + 2 - inset
        if y1 - y0 < 1:
            break
        c = roof[k % 2]
        g.box(0, y0, wall_h + k, w + 2, y1, wall_h + k + 1, c)
        if k > 0:
            g.box(0, y0 + 1, wall_h + k, w + 2, y1 - 1, wall_h + k + 1, c)
    ridge = wall_h + roof_h - 1
    # windows on -y (front) and +x (side)
    wins = []
    nx = max(1, (w - 2) // 5)
    floors = [2, wall_h - 4] if two_floors else [wall_h // 2 - 1]
    for fz in floors:
        for i in range(nx):
            cx = 1 + int((i + 0.5) * w / nx) - 1
            if door_x is not None and fz == floors[0] and abs(cx - door_x) < 3:
                continue
            wins.append(("y", cx, fz))
    for fz in floors:
        wins.append(("x", d // 2, fz))
    for n, (side, c, fz) in enumerate(wins):
        on = (lit is None and r.random() < lit_p) or (lit is not None and n in lit)
        col = "win" if on else "win_off"
        pane = (c + 1, 1, fz + 1, c + 3, 2, fz + 3) if side == "y" else (w, 1 + c + 1, fz + 1, w + 1, 1 + c + 3, fz + 3)
        if side == "y":
            g.box(c, 1, fz, c + 4, 2, fz + 4, "frame")
        else:
            g.box(w, 1 + c, fz, w + 1, 1 + c + 4, fz + 4, "frame")
        if toggle is not None and n == toggle and panes is not None:
            panes.append(pane)                     # left empty: the scene fits a lit and an unlit pane there and swaps them
        else:
            g.box(*pane, col)
    if door_x is not None:
        g.box(door_x, 1, 1, door_x + 3, 2, 6, "door")
        if wall_h > 7:
            g.box(door_x, 1, 6, door_x + 3, 2, 7, "frame")
        g.set(door_x + 2, 1, 3, "frame")
    # chimney
    cx = 1 + w // 4
    g.box(cx, d // 2 + 1, wall_h + roof_h - 1, cx + 2, d // 2 + 3, wall_h + roof_h + 3, "chim")
    return g


def tower(w=7, shaft=17, bell=6):
    """A bell tower: a plastered shaft with slit windows and lit clock faces on -y and +x, an open belfry
    with a glowing bell, a tiled pyramid roof and a spire. (w + 2) square, the shaft starts at (1, 1)."""
    S = w + 2
    g = Grid(PAL, (S, S, shaft + bell + 12))
    g.box(1, 1, 0, 1 + w, 1 + w, 2, "base")
    g.box(1, 1, 2, 1 + w, 1 + w, shaft, "wall_wh")
    for z in range(4, shaft, 6):
        g.box(1, 1, z, 1 + w, 1 + w, z + 1, "plaster2")
    c = 1 + w // 2
    for z in (6, 11):                                    # slit windows
        g.box(c, 1, z, c + 1, 2, z + 3, "win"); g.box(w, c, z, w + 1, c + 1, z + 3, "win")
    g.box(c - 1, 1, shaft - 6, c + 2, 2, shaft - 3, "win"); g.box(w, c - 1, shaft - 6, w + 1, c + 2, shaft - 3, "win")   # clocks
    g.box(1, 1, shaft, 1 + w, 1 + w, shaft + 1, "frame")
    for x in (1, w - 1):                                 # belfry: corner pillars, open between
        for y in (1, w - 1):
            g.box(x, y, shaft + 1, x + 2, y + 2, shaft + bell, "frame")
    g.box(c, c, shaft + 2, c + 1, c + 1, shaft + 5, "lamp")
    t = shaft + bell
    g.box(0, 0, t, S, S, t + 1, "frame")
    for k in range(5):
        i = k + 1
        if S - 2 * i < 1:
            break
        g.box(i, i, t + 1 + k, S - i, S - i, t + 2 + k, ("roof_r", "roof_r2")[k % 2])
    g.box(c, c, t + 6, c + 1, c + 1, t + 10, "iron")
    return g


def balcony(w=7, laundry=True, seed=1, split=False):
    """A balcony for a house front (-y): a slab 2 deep, a rail, and a line of laundry. 8 x 3 x 6 voxels,
    the wall is at y = 2; put it so its floor is the upper window's sill."""
    r = random.Random(seed)
    g = Grid(PAL, (w, 3, 6))
    cl = Grid(PAL, (w, 3, 6))
    g.box(0, 0, 0, w, 2, 1, "wood2")
    g.box(0, 0, 1, w, 1, 2, "rail_b")
    for x in (0, w - 1):
        g.box(x, 0, 1, x + 1, 1, 5, "rail_b")
    if laundry:
        g.box(0, 0, 4, w, 1, 5, "rail_b")
        x = 1
        while x < w - 1:
            c = r.choice(["cloth_w", "cloth_r", "cloth_b", "cloth_y", "cloth_w"])
            n = r.choice([1, 2])
            (cl if split else g).box(x, 0, 2, min(x + n, w - 1), 1, 4 if r.random() < 0.6 else 3, c)
            x += n + 1
    return (g, cl) if split else g


# ------------------------------------------------------------------ tree

def cherry(seed=4, R=8, trunk_h=9, split=False):
    """A cherry tree: a leaning trunk, branches and several separate clumps of blossom, each clump a
    scatter of voxels with gaps (dark branch showing through). Returns the grid (2R+4 square)."""
    r = random.Random(seed)
    S = 2 * R + 6
    H = trunk_h + R * 2 + 4
    g = Grid(PAL, (S, S, H))
    owner = np.zeros((S, S, H), np.int8)
    c = S // 2
    # trunk
    x, y = c, c
    for z in range(trunk_h):
        lean = int(z * 0.18)
        g.box(c + lean - 1, c - 1, z, c + lean + 1, c + 1, z + 1, "bark" if z % 3 else "bark2")
    top = (c + int(trunk_h * 0.18), c, trunk_h)
    clumps = []
    for k in range(7):
        a = 2 * math.pi * k / 7 + r.uniform(-0.3, 0.3)
        rad = R * (0.55 if k else 0.0) * r.uniform(0.8, 1.1)
        cx, cy = top[0] + math.cos(a) * rad, top[1] + math.sin(a) * rad
        cz = top[2] + 2 + (R * 0.45 if k else R * 0.9) + r.uniform(-1.5, 2)
        clumps.append((cx, cy, cz, R * r.uniform(0.38, 0.5) * (1.15 if k == 0 else 1.0)))
    def line(p, q, col="bark2"):
        n = int(max(abs(q[i] - p[i]) for i in range(3))) + 1
        for i in range(n + 1):
            t = i / n
            g.set(*(int(round(p[j] + (q[j] - p[j]) * t)) for j in range(3)), col)
    for cx, cy, cz, rr in clumps:
        line(top, (cx, cy, cz - rr * 0.6))
    for ci, (cx, cy, cz, rr) in enumerate(clumps):
        for i in range(int(cx - rr) - 1, int(cx + rr) + 2):
            for j in range(int(cy - rr) - 1, int(cy + rr) + 2):
                for k in range(int(cz - rr) - 1, int(cz + rr) + 2):
                    d = math.sqrt((i - cx) ** 2 + (j - cy) ** 2 + ((k - cz) * 1.15) ** 2)
                    if d > rr + r.uniform(-0.6, 0.6):
                        continue
                    # gaps: more toward the middle and the underside, so the clump is a cloud of petals
                    if r.random() < 0.26 + 0.2 * (1 - d / rr) * 0.5:
                        continue
                    shade = (k - cz) / rr + 0.5 * (cx - i) / rr * 0 + r.uniform(-0.35, 0.35)
                    col = "bl4" if shade > 0.55 else "bl2" if shade > 0.15 else "bl1" if shade > -0.35 else "bl3"
                    if d < rr * 0.45 and r.random() < 0.35:
                        col = "bl_dark"
                    g.set(i, j, k, col)
                    if 0 <= i < S and 0 <= j < S and 0 <= k < H:
                        owner[i, j, k] = ci + 1
    if split:
        # the trunk and branches stay; each blossom clump is a part of its own, sharing the tree's frame (S1's drifting petals are the swarm's now)
        parts = []
        for ci in range(len(clumps)):
            cg = Grid(PAL, (S, S, H)); m = owner == ci + 1
            cg.a[m] = g.a[m]; g.a[m] = 0
            parts.append(cg)
        return g, parts, (c, c), top
    for _ in range(18):
        g.set(int(c + r.uniform(-R, R)), int(c + r.uniform(-R, R)), int(r.uniform(0, trunk_h + R * 0.8)), r.choice(["bl2", "bl4", "petal"]))
    return g, (c, c)


def bush(w=5, d=4, h=3, seed=1, col=("leaf", "leaf2"), dots=None):
    r = random.Random(seed)
    g = Grid(PAL, (w, d, h))
    for x in range(w):
        for y in range(d):
            hh = h - int(1.2 * (abs(x - (w - 1) / 2) / w * 2 + abs(y - (d - 1) / 2) / d * 2) * r.uniform(0.6, 1.3))
            for z in range(max(hh, 1)):
                g.set(x, y, z, col[0] if r.random() > 0.35 else col[1])
            if dots and r.random() < 0.25 and hh >= 1:
                g.set(x, y, max(hh, 1) - 1, r.choice(dots))
    return g


def moon(r=3):
    """A voxel moon: a disc facing +x/-y's diagonal, lit rim, a few darker craters."""
    n = 2 * r + 1
    g = Grid(PAL, (1, n, n))
    for y in range(n):
        for z in range(n):
            if (y - r) ** 2 + (z - r) ** 2 <= r * r + 1:
                g.set(0, y, z, "moon2" if _hash(y, z, 0, 9) > 0.8 else "moon")
    return g
