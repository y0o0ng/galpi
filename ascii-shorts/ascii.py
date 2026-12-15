"""④ ASCII: picture -> glyphs. Knows nothing about the scene; it reads the planes animate.py
makes and draws them in the fixed look (lab.py LOOK, README "ASCII 연구").

Per layer grid, every cell takes its mean color; brightness (luma mixed with the brightest
channel) picks the glyph whose measured ink coverage matches; strict edges become direction
glyphs outside bright cells; the darkest cells show a dim dot; strokes stay bright in the
cell's own hue and HDR overflow is added on top so lights spill into the glow.

Tone range and edge threshold come from one reference picture, not from each frame, so a
light that brightens one corner does not re-expose the whole frame.
"""
import numpy as np
from PIL import Image, ImageFilter
from raster import RAMP, SPARK0, EDGE0, DOT0, DIRS, ramp, draw, expand
from materials import STYLES

LUMA = np.array([0.2126, 0.7152, 0.0722], np.float32)


def pool(a, cell, how="mean"):
    cw, ch = cell
    h, w = a.shape[:2]
    rows, cols = -(-h // ch), -(-w // cw)
    pad = [(0, rows * ch - h), (0, cols * cw - w)] + [(0, 0)] * (a.ndim - 2)
    a = np.pad(a, pad, mode="edge").reshape(rows, ch, cols, cw, *a.shape[2:])
    return a.max((1, 3)) if how == "max" else a.mean((1, 3))


def center(a, cell):
    cw, ch = cell
    h, w = a.shape[:2]
    ys = np.minimum(np.arange(-(-h // ch)) * ch + ch // 2, h - 1)
    xs = np.minimum(np.arange(-(-w // cw)) * cw + cw // 2, w - 1)
    return a[ys][:, xs]


def tone_of(rgb):
    return 0.5 * (rgb @ LUMA) + 0.5 * rgb.max(-1)


def edge_tensor(rgb, cell):
    """Difference of Gaussians on luminance, then the structure tensor per cell:
    strength, coherence (0 noisy .. 1 a clean line) and line direction 0..3."""
    g = np.clip(rgb @ LUMA, 0, 1)
    a = Image.fromarray((g * 255).astype(np.uint8))
    d = (np.asarray(a.filter(ImageFilter.GaussianBlur(1.0)), np.float32)
         - np.asarray(a.filter(ImageFilter.GaussianBlur(2.2)), np.float32)) / 255
    d = np.asarray(Image.fromarray((np.clip(d * 4 + 0.5, 0, 1) * 255).astype(np.uint8))
                   .filter(ImageFilter.GaussianBlur(1.2)), np.float32) / 255
    p = np.pad(d, 1, mode="edge")
    gx = (p[1:-1, 2:] - p[1:-1, :-2]) / 2
    gy = (p[2:, 1:-1] - p[:-2, 1:-1]) / 2
    cw, ch = cell
    jxx, jyy, jxy = (pool(v, cell) * cw * ch for v in (gx * gx, gy * gy, gx * gy))
    e = jxx + jyy
    coh = np.sqrt((jxx - jyy) ** 2 + 4 * jxy ** 2) / (e + 1e-9)
    line = np.degrees(0.5 * np.arctan2(2 * jxy, jxx - jyy) + np.pi / 2) % 180
    return np.sqrt(e), coh, (np.round(line / 45).astype(np.int8) % 4)   # 0 -  1 \  2 |  3 /


def patches(rgb, cell):
    """Each cell's tone pattern at full resolution, mean removed: (rows, cols, ch, cw)."""
    cw, ch = cell
    t = tone_of(np.clip(rgb, 0, 1))
    h, w = t.shape
    rows, cols = -(-h // ch), -(-w // cw)
    t = np.pad(t, [(0, rows * ch - h), (0, cols * cw - w)], mode="edge").reshape(rows, ch, cols, cw).transpose(0, 2, 1, 3)
    return (t - t.mean((2, 3), keepdims=True)).astype(np.float32)


def form_patches(f, cell):
    """The cell's form, not its texture or added light: glints filled in from around them, the
    tone softened past fine texture, plus which pixels belong to the cell's own material (its
    outline). Mean removed: (rows, cols, ch, cw)."""
    from analyze import blur as box
    cw, ch = cell
    if "form" in f:
        t = tone_of(np.clip(f["form"], 0, 1))            # the scene drawn without its added light
    else:
        t = tone_of(np.clip(f["rgb"], 0, 1))
        t = np.where(f["spark"] > 0.3, box(box(t, 4), 4), t)
    t = box(box(t, 1), 1)
    h, w = t.shape
    rows, cols = -(-h // ch), -(-w // cw)
    cells = lambda a: np.pad(a, [(0, rows * ch - h), (0, cols * cw - w)], mode="edge").reshape(rows, ch, cols, cw).transpose(0, 2, 1, 3)
    p = cells(t)
    if "style" in f:
        s = cells(f["style"])
        p = p + 0.5 * (s == center(f["style"], cell)[:rows, :cols, None, None])
    return (p - p.mean((2, 3), keepdims=True)).astype(np.float32)


def ink_of(layer):
    """Every atlas glyph's ink coverage at this layer's size."""
    from raster import atlas
    return atlas(layer["cell"], layer["font"]).mean((1, 2))


def majority(style, cell):
    """Per cell, the material covering most of it."""
    kinds = np.unique(style)
    share = np.stack([pool((style == s).astype(np.float32), cell) for s in kinds], -1)
    return kinds[share.argmax(-1)].astype(style.dtype)


def surface(normal, cell):
    """Per cell, from a view-space normal plane: how much of the cell is surface, how much that
    surface faces the camera, and the screen tilt of its normal (x right, y down)."""
    o = pool((np.abs(normal).sum(-1) > 0).astype(np.float32), cell)
    s = np.maximum(o, 1e-3)[..., None]
    v = pool(normal, cell) / s
    return dict(surface=o, facing=v[..., 2], tilt=np.stack([v[..., 0], -v[..., 1]], -1))


def dither_noise(shape):
    """A fixed, evenly spread threshold per cell (interleaved gradient noise): no clumps, no flicker."""
    y, x = np.mgrid[0:shape[0], 0:shape[1]].astype(np.float64)
    return np.mod(52.9829189 * np.mod(0.06711056 * x + 0.00583715 * y, 1), 1).astype(np.float32)


def ink_pick(target, c, noise):
    """Index into the ink-sorted glyph set c: the nearest glyph, or with noise, a mix of the two
    glyphs around the target in proportion to where it lies between them."""
    if noise is None:
        return np.abs(target[..., None] - c).argmin(-1)
    lo = np.clip(np.searchsorted(c, target, side="right") - 1, 0, len(c) - 1)
    hi = np.minimum(lo + 1, len(c) - 1)
    frac = np.where(hi > lo, (target - c[lo]) / np.maximum(c[hi] - c[lo], 1e-6), 0)
    # Not between the emptiest glyph and the next: a stroke is drawn bright, so a dithered dot on
    # near-black reads as a star, not as a faint tone. There the nearest glyph is kept.
    return np.where(lo == 0, np.where(frac > 0.5, hi, lo), np.where(frac > noise, hi, lo))


def blur_cells(a, sigma):
    """Gaussian blur over the cell grid (separable, edges held)."""
    r = int(3 * sigma)
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma) ** 2)
    k = (k / k.sum()).astype(np.float32)
    p = np.pad(a.astype(np.float32), r, mode="edge")
    p = np.stack([np.convolve(c, k, "valid") for c in p.T]).T
    return np.stack([np.convolve(row, k, "valid") for row in p])


class Ascii:
    def __init__(self, preset, reference, seed=11):
        """reference: a plain HDR picture of the scene that fixes the tone range and edge threshold."""
        self.P = preset
        self.L = preset["look"]
        b = tone_of(np.clip(reference, 0, 1))
        self.lo, self.hi = np.percentile(b, [1, 99.5])
        self.edge_cut = {}
        for layer in preset["layers"]:
            mag, _, _ = edge_tensor(reference, layer["cell"])
            # floor: a near-black reference has no edges to take a percentile of (real scenes: 0.074 and up)
            self.edge_cut[tuple(layer["cell"])] = max(np.percentile(mag, self.L["edge_pct"]), 0.03)
        self.rng = np.random.default_rng(seed)

        self.state = {}

    def measure(self, f, layers_used):
        """Stateless and per frame: everything a cell needs, pooled from the frame planes.
        This is the costly part; it runs in parallel."""
        out = []
        for k in layers_used:
            layer = self.P["layers"][k]; cell = layer["cell"]
            rgb = pool(f["rgb"], cell)
            base = np.clip(rgb, 0, 1)
            mag, coh, which = edge_tensor(f["rgb"], cell)
            out.append(dict(
                # HDR light beyond white goes to the glow; a clip's light past its display (`over`) joins it
                k=k, base=base, over=rgb - base + (pool(f["over"], cell) if "over" in f else 0),
                b=np.clip((tone_of(base) - self.lo) / max(self.hi - self.lo, 1e-6), 0, 1),
                edge=mag / self.edge_cut[tuple(cell)], coh=coh, which=which,
                spark=center(f["spark"], cell), point=center(f["rgb"], cell), vis=pool(f["vis"], cell), decode=center(f["decode"], cell),
                # what the cell is made of (materials.py): with object ids, what most of it is made of
                style=(majority(f["style"], cell) if self.L.get("objects") else center(f["style"], cell)) if "style" in f else None,
                rim=pool(f["rim"], cell, "max"), rim_dir=center(f["edge_dir"], cell),
                # float16: a 30 s render keeps every frame's measurement, and these are most of it
                patch=patches(f["rgb"], cell).astype(np.float16) if self.L.get("shape") else None,
                form=form_patches(f, cell).astype(np.float16) if self.L.get("shape") else None,
                claim=center(f["layer"], cell) == k,
                normal=surface(f["normal"], cell) if "normal" in f else None))
        return out

    def choose(self, measured):
        """Glyphs and colors, in frame order. Time coherence: a cell keeps its glyph until its
        tone moves more than look.hold away from the tone it was drawn at, and an edge glyph
        turns on above the threshold but only off below (1 - edge_hold) x it."""
        L = self.L; hold, eh = L.get("hold", 0.0), L.get("edge_hold", 0.0)
        parts = []
        for m in measured:
            layer = self.P["layers"][m["k"]]
            order, cov = ramp(layer["cell"], layer["font"])
            b = m["b"]
            nm = L.get("normals") if m["normal"] is not None else None
            on_surface = nm and m["normal"]["surface"] > 0.5
            if nm:      # a surface turned away from the camera inks less: the form's turn reads as density
                face = np.clip(m["normal"]["facing"], 0, 1) ** 0.7
                b = np.where(on_surface, b * (1 - nm["facing"] + nm["facing"] * face), b)
            st = self.state.get(m["k"])
            self._shape_state = {}
            live = (m["vis"] >= 1) & ~m["decode"]                 # transitions always follow the picture
            noise = dither_noise(b.shape) if L.get("dither") else None
            # a cell the picture leaves empty goes empty: from a dim glyph the step to black is
            # smaller than hold, and the dot would stay on the black for good
            empty = ink_pick(b ** L["cover_gamma"] * cov[-1], cov, noise) == 0
            held = b if st is None else np.where(live & ~empty & (np.abs(b - st["b"]) <= hold), st["b"], b)
            idx = order[ink_pick(held ** L["cover_gamma"] * cov[-1], cov, noise)]
            # A style (materials.py) can draw its cells from its own glyph set, same tone mapping.
            # A lighter set inks less: its strokes are brightened by the ink ratio so tone is kept.
            ink = np.ones(idx.shape, np.float32)
            if m["style"] is not None:
                for name, sty in L.get("styles", {}).items():
                    if "glyphs" in sty:
                        o2, c2 = ramp(layer["cell"], layer["font"], sty["glyphs"])
                        sel = m["style"] == STYLES.index(name)
                        if sel.any():
                            target = held ** L["cover_gamma"] * c2[-1]
                            pick = ink_pick(target, c2, noise)
                            if sty.get("shape") and m["patch"] is not None:
                                sh = sty["shape"] if isinstance(sty["shape"], dict) else {}
                                src = (m["form"] if sh.get("signal") == "form" else m["patch"]).astype(np.float32)
                                pick = self.shape_pick(layer, o2, c2, target, src, pick, sel, st, name, sh)
                            idx = np.where(sel, o2[pick], idx)
                            ink = np.where(sel, cov[-1] / c2[-1], ink)

            # Bright surface cells draw from the ramp of the direction their surface runs (across
            # its tilt, along the contour), same ink, so a smooth curved face shows its curve
            # instead of rows of the densest glyph. A light direction glyph is drawn brighter.
            if nm:
                tx, ty = m["normal"]["tilt"][..., 0], m["normal"]["tilt"][..., 1]
                q = np.round(((np.degrees(np.arctan2(ty, tx)) + 90) % 180) / 45).astype(int) % 4
                sel = on_surface & (held > nm["direction"]) & (np.hypot(tx, ty) > 0.25)
                if m["style"] is not None:    # a material with glyphs of its own keeps them
                    own = [STYLES.index(n) for n, s in L.get("styles", {}).items() if "glyphs" in s]
                    sel &= ~np.isin(m["style"], own)
                have = ink_of(layer)[idx]
                for d, chars in enumerate(DIRS):
                    o3, c3 = ramp(layer["cell"], layer["font"], chars)
                    p3 = ink_pick(np.minimum(have, c3[-1]), c3, noise)
                    s3 = sel & (q == d)
                    idx = np.where(s3, o3[p3], idx)
                    ink = np.where(s3, ink * np.clip(have / c3[p3], 0.5, 2.0), ink)

            # A thin edge glyph in a bright cell reads as a hole: keep edges out of the light.
            band = (held > 0.08) & (held < L["edge_max"])
            strict = (m["edge"] > 1) & (m["coh"] > L["edge_coherence"]) & band
            if st is None:
                edge, which = strict, m["which"]
            else:
                keep = st["edge"] & live & (m["edge"] > 1 - eh) & (m["coh"] > L["edge_coherence"] * (1 - eh)) & band
                edge = keep | strict
                which = np.where(keep, st["which"], m["which"])
            self.state[m["k"]] = dict(b=held, edge=edge, which=which, **self._shape_state)
            idx = np.where(edge, EDGE0 + which, idx)

            base = m["base"]
            hue = base / np.maximum(base.max(-1, keepdims=True), 1e-3)
            # Bright strokes read paler than the same color dim: push the glyph color away from
            # gray in proportion to the cell's tone, then renormalize so brightness is unchanged.
            bs = L.get("bright_sat", 0.0)
            if bs:
                g = (hue @ np.array([0.299, 0.587, 0.114], np.float32))[..., None]
                hue = np.maximum(g + (hue - g) * (1 + bs * b[..., None]), 0)
                hue = hue / np.maximum(hue.max(-1, keepdims=True), 1e-3)
            # Perceived brightness ~ ink coverage x stroke brightness: strokes stay bright, coverage carries tone.
            fg = hue * ((L["stroke"] + (1 - L["stroke"]) * b) * L["gain"] * ink)[..., None]
            fg = np.where(edge[..., None], fg * 1.25, fg) + m["over"]
            dark = idx == order[0]
            idx = np.where(dark, DOT0, idx)
            fg = np.where(dark[..., None], np.maximum(fg, hue * L["dot"]), fg)
            bg = base * L["bg"]                                   # zero on black: a hero on black stays alone
            # Region-adaptive: where the neighbourhood is dark (the cell tones blurred broadly),
            # the dots and the cell background fade out continuously, so dark regions go empty
            # and bright ones keep the full look. Fading, not cutting, leaves no hard holes.
            ad = L.get("adapt")
            if ad:
                region = blur_cells(held, ad["sigma"])
                u = np.clip((ad["light"] - region) / (ad["light"] - ad["dark"]), 0, 1)
                w = (u * u * (3 - 2 * u))[..., None]
                fg = np.where(dark[..., None], fg * (1 - w), fg)
                bg = bg * (1 - w)

            sp = m["spark"]
            idx = np.where(sp > 1.0, SPARK0 + 1, np.where(sp > 0.5, SPARK0, idx))
            # a sparkle has the color of the point that sparkles, not of its cell: a white gleam
            # on a red lamp stays white
            pt = np.maximum(m["point"], 0)
            pt_hue = pt / np.maximum(pt.max(-1, keepdims=True), 1e-3)
            fg = np.where((sp > 0.5)[..., None], pt_hue * fg.max(-1, keepdims=True), fg)

            # Build and disperse: hidden cells are blank, cells mid-transition show scrambled glyphs.
            vis, decode = m["vis"], m["decode"]
            idx = np.where(decode, self.rng.integers(3, len(RAMP), idx.shape), idx)
            fg = fg * np.where(decode, 0.5 + vis, vis)[..., None]
            bg = bg * vis[..., None]
            idx = np.where(vis <= 0, 0, idx)

            # The hero's outline while its body is empty.
            rim, rd = m["rim"], m["rim_dir"]
            out = (rim.max(-1) > 0) & (rd >= 0)
            idx = np.where(out, EDGE0 + np.maximum(rd, 0), idx)
            fg = np.where(out[..., None], np.maximum(fg, rim), fg)
            parts.append((layer, idx.astype(np.int16), fg.astype(np.float32), bg.astype(np.float32), m["claim"]))
        return parts

    def shape_pick(self, layer, o2, c2, target, patch, pick, sel, st, name, override=None):
        """Among glyphs close in ink to the cell's tone, the one whose mask looks most like the
        cell's own pixel pattern (structure-based ASCII art). Flat cells keep the ink match; a
        cell keeps its last glyph while that glyph scores within look.shape.keep of the best."""
        S = {**self.L["shape"], **(override or {})}
        from raster import atlas
        g = atlas(layer["cell"], layer["font"])[o2]                     # (n, ch, cw)
        gz = g - g.mean((1, 2), keepdims=True)
        gn = np.sqrt((gz ** 2).sum((1, 2)))
        pn = np.sqrt((patch ** 2).sum((2, 3)))
        corr = np.einsum("rcyx,nyx->rcn", patch, gz) / (pn[..., None] * np.maximum(gn, 1e-6) + 1e-6)
        # how much pattern the cell really has: none on flat water, full on a crisp ripple
        cw_ = np.clip(pn / (S["contrast"] * np.sqrt(patch.shape[2] * patch.shape[3])), 0, 1)
        tone = ((c2 - target[..., None]) / (S["sigma"] * c2[-1])) ** 2
        score = S["weight"] * cw_[..., None] * corr - tone
        best = score.argmax(-1)
        if "form_min" in S:                 # little form: the ink (dithered) choice decides
            best = np.where(cw_ >= S["form_min"], best, pick)
        key = "shape_" + name
        prev = None if st is None else st.get(key)
        if prev is not None:
            ps = np.take_along_axis(score, prev[..., None], -1)[..., 0]
            bs = np.take_along_axis(score, best[..., None], -1)[..., 0]
            best = np.where(ps >= bs - S["keep"], prev, best)
        self._shape_state[key] = best
        return best

    def render(self, f, layers_used):
        return compose(self.choose(self.measure(f, layers_used)), f["rgb"].shape[1::-1])


def compose(parts, size):
    """Glyph grids -> HDR picture; layers drawn back to front, a nearer one covers where it claims."""
    out = None
    for layer, idx, fg, bg, claim in parts:
        img = draw(layer, idx, fg, bg, size)
        if out is None:
            out = img
        else:
            c = expand(layer, claim, size)
            out[c] = img[c]
    return out
