"""⑤ Shade: for one layer at time t, choose every cell's glyph and HDR color.

Brightness level picks the glyph family, structure (edges, local contrast) picks the
density inside it, so flat areas stay sparse and detail stays dense. Depth dims and
desaturates far layers. Lights are HDR and neon: they keep their hue and overflow
into bloom instead of turning white.
"""
import numpy as np
from analyze import CW as LW, CH as LH, COLS as LC, ROWS as LR
from timeline import visibility, light_gain, twinkle, breath, ambient, smoothstep

RAMP = " .,:;-~=+*xoO#%@"
SPARK = "+*"
EDGE = "-\\|/"                       # line at 0, 45, 90, 135 degrees (y down)
GLYPHS = RAMP + SPARK + EDGE
SPARK0, EDGE0 = len(RAMP), len(RAMP) + len(SPARK)
FAMILY = np.array([(0, 3), (1, 6), (4, 10), (7, 14), (9, 15)])   # glyph range per brightness level


def grid(cell, size):
    cw, ch = cell
    rows, cols = -(-size[1] // ch), -(-size[0] // cw)
    py = (np.arange(rows) + 0.5) * ch
    px = (np.arange(cols) + 0.5) * cw
    return py, px


def through_camera(py, px, focus, z, drift, parallax):
    """Where a screen cell center looks in the picture, for a layer with this parallax."""
    zk = 1 + z * parallax
    sy = focus[1] + (py - focus[1]) / zk + drift[1] * parallax
    sx = focus[0] + (px - focus[0]) / zk + drift[0] * parallax
    return sy, sx


def glyph_index(level, density):
    lo, hi = FAMILY[level, 0], FAMILY[level, 1]
    return (lo + np.round(density * (hi - lo))).astype(np.int16)


def desaturate(c, amount):
    g = c.mean(-1, keepdims=True)
    return c * (1 - amount) + g * amount


def shade_background(S, layer, depth_index, t, z, drift, size):
    P = S.preset; T = S.T; ex = P["exposure"] * layer["dim"]
    py, px = grid(layer["cell"], size)
    sy, sx = through_camera(py, px, S.hero_center, z, drift, layer["parallax"])
    li = np.clip((sy / LH).astype(int), 0, LR - 1)[:, None]
    lj = np.clip((sx / LW).astype(int), 0, LC - 1)[None, :]
    g = lambda a: a[li, lj]

    b, lvl, st = g(S.bright), g(S.level), g(S.structure)
    density = np.clip(0.5 * b + 0.5 * st, 0, 1)
    idx = glyph_index(lvl, density)
    amb = ambient(t, T, px[None, :], py[:, None])
    v = ex * (0.45 + 1.1 * b ** 0.6) * (1 + amb)
    col = desaturate(g(S.hue), layer["desat"]) * v[..., None]

    edge = g(S.edge_on)
    idx = np.where(edge, EDGE0 + g(S.edge_dir), idx)
    rim = desaturate(g(S.rim_hue), layer["desat"]) * (ex * (0.6 + 1.2 * g(S.rim_bright) ** 0.5))[..., None]
    col = np.where(edge[..., None], np.maximum(col, rim), col)

    times = {k: g(a) for k, a in S.times.items()}
    on = light_gain(t, times)
    # Highlights twinkle, each with its own peak and rhythm.
    hl = g(S.highlight) * on * (0.4 + 1.6 * twinkle(t, T, g(S.k), g(S.phase), g(S.amp)))
    idx = np.where(hl > 1.0, SPARK0 + 1, np.where(hl > 0.5, SPARK0, idx))
    col = col + g(S.neon) * (hl * 1.8 * P["exposure"])[..., None]
    # Light sources breathe: the lit core shrinks and returns, never grows past its own size.
    rho = g(S.light_rho)
    r = breath(t, T, P["lights"]["breath_cycles"], g(S.light_phase), P["lights"]["breath_shrink"])
    core = np.where(np.isfinite(rho), smoothstep(r + 0.08, r - 0.08, np.where(np.isfinite(rho), rho, 9)), 0) * on
    col = col * (1 + core * (P["lights"]["boost"] - 1))[..., None] + g(S.neon) * (core * 0.6 * P["exposure"])[..., None]

    vis, decoding = visibility(t, times)
    rnd = S.rng.integers(3, len(RAMP), idx.shape)
    idx = np.where(decoding, rnd, idx)
    col = col * np.where(decoding, 0.5 + vis, vis)[..., None]
    idx = np.where(vis <= 0, 0, idx)
    claim = g(S.depth_level) == depth_index if depth_index > 0 else np.ones(idx.shape, bool)
    return idx, col.astype(np.float32), claim


def shade_hero(S, layer, t, z, drift, pose, size):
    P = S.preset; T = S.T; tl = P["timeline"]; ex = P["exposure"] * P["hero"]["exposure"]
    py, px = grid(layer["cell"], size)
    sy, sx = through_camera(py[:, None], px[None, :], S.hero_center, z, drift, layer["parallax"])
    off, rot = pose
    dy, dx = sy - (S.hero_center[1] + off[1]), sx - (S.hero_center[0] + off[0])
    c, s = np.cos(-rot), np.sin(-rot)
    qx = (c * dx - s * dy) / S.hero_scale + S.hero_size[0] / 2
    qy = (s * dx + c * dy) / S.hero_scale + S.hero_size[1] / 2
    inb = (qx >= 0) & (qy >= 0) & (qx < S.hero_size[0] - 1) & (qy < S.hero_size[1] - 1)
    hi_ = np.clip(qy.astype(int), 0, int(S.hero_size[1]) - 1)
    hj = np.clip(qx.astype(int), 0, int(S.hero_size[0]) - 1)
    g = lambda a: a[hi_, hj]

    claim = inb & (g(S.hero_alpha) > 0.5)
    b, lvl, st, dist = g(S.hero_bright), g(S.hero_level), g(S.hero_structure), g(S.hero_dist)
    idx = glyph_index(lvl, np.clip(0.65 * b + 0.35 * st, 0, 1))
    v = ex * (0.5 + 1.1 * b ** 0.6)
    col = g(S.hero_hue) * v[..., None]
    edge = g(S.hero_edge_on)
    idx = np.where(edge, EDGE0 + g(S.hero_edge_dir), idx)
    col = np.where(edge[..., None], col * 1.25, col)

    on = smoothstep(tl["ignite"][0], tl["ignite"][0] + 0.8, t) * (1 - smoothstep(tl["lights_off"][1] - 0.6, tl["lights_off"][1], t))
    hl = g(S.hero_highlight) * on * (0.3 + 1.2 * twinkle(t, T, 23, dist * 40, 1.0))
    col = col + g(S.hero_neon) * (hl * 1.6 * P["exposure"])[..., None]

    # The fill grows from the hero's center and shrinks back; the outline never leaves.
    f0, f1 = tl["hero_fill"]; u0, u1 = tl["hero_unfill"]
    fill = smoothstep(f0 + (f1 - f0 - 0.4) * dist, f0 + (f1 - f0 - 0.4) * dist + 0.4, t)
    unfill = smoothstep(u0 + (u1 - u0 - 0.4) * dist, u0 + (u1 - u0 - 0.4) * dist + 0.4, t)
    vis = fill * (1 - unfill)
    decoding = (vis > 0) & (vis < 1)
    idx = np.where(decoding, S.rng.integers(3, len(RAMP), idx.shape), idx)
    col = col * np.where(decoding, 0.5 + vis, vis)[..., None]
    idx = np.where(vis <= 0, 0, idx)

    outline = g(S.hero_outline) & claim
    rim = g(S.hero_neon) * (ex * (1.0 + 0.6 * on))
    idx = np.where(outline, EDGE0 + g(S.hero_edge_dir), idx)
    col = np.where(outline[..., None], np.maximum(col, rim), col)
    return idx, col.astype(np.float32), claim
