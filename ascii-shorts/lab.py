"""Still-image ASCII lab: render one picture with techniques switched on one at a time.

    python lab.py                      # all experiments -> out/lab/
    python lab.py --ref2 frame.png     # also experiment A (re-render a reference frame)

A "look" is a dict of switches; render(img, look) is a pure image -> ASCII image function.
"""
import argparse, pathlib
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = pathlib.Path(__file__).resolve().parent
OUT = ROOT / "out" / "lab"
BOLD = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"
REGULAR = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"
SHORT = " .,:;-~=+*xoO#%@"
# Paul Bourke's ordering, used only as a candidate set: the order we use is measured in our font.
LONG = " .'`^\",:;Il!i><~+_-?][}{1)(|/tfjrxnuvczXYUJCLQ0OZmwqpdbkhao*#MW&8%B@$"
REF2_SET = " .:;+rcvixtJoX%$"                # the glyphs read off reference 2, ordered by our measurement
EDGE = "-\\|/"                              # line at 0, 45, 90, 135 degrees (y down)
# Hangul letters (jamo) only, no syllables. Full-width glyphs, so they are fitted into the cell.
JAMO = " ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ"
JAMO_EDGE = "ㅡ\\ㅣ/"                        # \ and / are symbols, not Latin letters
CJK_BOLD = "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"
CJK_MED = "/usr/share/fonts/opentype/noto/NotoSansCJK-Medium.ttc"

BASE = dict(cell=(8, 12), font=BOLD, size=12, ramp="short", edges="loose", bg=0.0, dots=False,
            color="source", tint=(0.62, 0.86, 0.85), glow=0.0, gain=1.5, gamma=1.0,
            stroke=None, cover_gamma=1.0, bg_mode="cell", crt=None,
            lift=0.0, dark=0.08, tone="luma", sat=0.0, edge_max=1.0,
            fit=False, edge_set=EDGE, dot=".", heavy=0, dither=0.0, heavy_set=None)


def atlas(chars, cell, font_path, size, fit=False):
    cw, ch = cell
    if fit:
        return fitted_atlas(chars, cell, font_path, size)
    font = ImageFont.truetype(font_path, size)
    masks = []
    for c in chars:
        im = Image.new("L", (cw, ch))
        d = ImageDraw.Draw(im)
        l, t, r, b = d.textbbox((0, 0), c, font=font)
        d.text(((cw - (r - l)) / 2 - l, (ch - (b - t)) / 2 - t), c, fill=255, font=font)
        masks.append(np.asarray(im, np.float32) / 255)
    return np.stack(masks)


def fitted_atlas(chars, cell, font_path, size):
    """Full-width glyphs: draw each on an em square at 4x, then resize the square into the
    cell (squeezing it when the cell is not square). `size` is the em size in cell pixels."""
    cw, ch = cell
    k = 4
    font = ImageFont.truetype(font_path, size * k, index=1)      # index 1 = the KR face of the collection
    em = size * k
    big = []
    for c in chars:
        im = Image.new("L", (em, em))
        if c.strip():
            d = ImageDraw.Draw(im)
            l, t, r, b = d.textbbox((0, 0), c, font=font)
            d.text(((em - (r - l)) / 2 - l, (em - (b - t)) / 2 - t), c, fill=255, font=font)
        big.append(im)
    # The em square has generous side bearings: crop to the ink box shared by the whole set
    # (plus a hair of gap) so the letters use the cell, while keeping their relative sizes.
    boxes = [im.getbbox() for im in big if im.getbbox()]
    x0, y0 = min(b[0] for b in boxes), min(b[1] for b in boxes)
    x1, y1 = max(b[2] for b in boxes), max(b[3] for b in boxes)
    g = em // 16
    crop = (max(x0 - g, 0), max(y0 - g, 0), min(x1 + g, em), min(y1 + g, em))
    return np.stack([np.clip(np.asarray(im.crop(crop).resize((cw, ch), Image.LANCZOS), np.float32) / 255, 0, 1)
                     for im in big])


def ramp(kind, cell, font_path, size, fit=False):
    """Glyphs sorted by measured ink coverage, deduplicated so each step is distinct."""
    chars = {"short": SHORT, "long": LONG, "ref2": REF2_SET, "jamo": JAMO}.get(kind, kind)   # or a literal set
    m = atlas(chars, cell, font_path, size, fit)
    cov = m.mean((1, 2))
    order = np.argsort(cov, kind="stable")
    out, last = [], -1
    for i in order:
        if cov[i] - last > 0.002 or chars[i] == " ":
            out.append(chars[i]); last = cov[i]
    return "".join(out), np.array([cov[chars.index(c)] for c in out])


def mixed_table(L):
    """Latin glyphs for the whole range, then the Hangul letters that are heavier than the
    heaviest Latin glyph stacked on top, so the brightest cells get more ink."""
    cell, size = L["cell"], L["size"]
    lc, lcov = ramp("ref2", cell, L["font"], size)
    jc, jcov = ramp("jamo", cell, CJK_BOLD, size, True)
    if L["heavy_set"]:                     # an explicit pick, e.g. letters whose ink is evenly spread
        keep = [jc.index(c) for c in L["heavy_set"] if c in jc]
    else:
        keep = [i for i in range(len(jc)) if jcov[i] > lcov[-1] + 0.01][-L["heavy"]:] if L["heavy"] else []
    keep = sorted(keep, key=lambda i: jcov[i])
    chars = lc + "".join(jc[i] for i in keep)
    cov = np.concatenate([lcov, jcov[keep]])
    masks = np.concatenate([atlas(lc, cell, L["font"], size),
                            fitted_atlas("".join(jc[i] for i in keep), cell, CJK_BOLD, size) if keep else np.zeros((0, cell[1], cell[0]), np.float32),
                            atlas(L["edge_set"] + L["dot"], cell, L["font"], size)])
    return chars, cov, masks


def cells_of(img, cell):
    """Per-cell mean color and the luminance image at cell resolution."""
    cw, ch = cell
    H, W, _ = img.shape
    rows, cols = H // ch, W // cw
    c = img[:rows * ch, :cols * cw].reshape(rows, ch, cols, cw, 3).mean((1, 3))
    return c


def lum(rgb):
    return rgb @ np.array([0.2126, 0.7152, 0.0722], np.float32)


def cell_edges(img, cell, mode):
    """Structure tensor per cell. 'loose' is what the shorts renderer does now; 'strict' keeps
    only long, clean boundaries (high strength and coherence) after a Difference of Gaussians."""
    if mode == "none":
        return None, None
    g = lum(img)
    if mode == "strict":
        a = Image.fromarray((np.clip(g, 0, 1) * 255).astype(np.uint8))
        g = (np.asarray(a.filter(ImageFilter.GaussianBlur(1.0)), np.float32)
             - np.asarray(a.filter(ImageFilter.GaussianBlur(2.2)), np.float32)) / 255
        g = np.asarray(Image.fromarray(np.clip(g * 4 + 0.5, 0, 1) * 255).convert("L")
                       .filter(ImageFilter.GaussianBlur(1.2)), np.float32) / 255
    p = np.pad(g, 1, mode="edge")
    gx = (p[1:-1, 2:] - p[1:-1, :-2]) / 2
    gy = (p[2:, 1:-1] - p[:-2, 1:-1]) / 2
    cw, ch = cell
    rows, cols = g.shape[0] // ch, g.shape[1] // cw
    blk = lambda a: a[:rows * ch, :cols * cw].reshape(rows, ch, cols, cw).sum((1, 3))
    jxx, jyy, jxy = blk(gx * gx), blk(gy * gy), blk(gx * gy)
    e = jxx + jyy
    coh = np.sqrt((jxx - jyy) ** 2 + 4 * jxy ** 2) / (e + 1e-9)
    line = np.degrees(0.5 * np.arctan2(2 * jxy, jxx - jyy) + np.pi / 2) % 180
    which = np.round(line / 45).astype(int) % 4
    mag = np.sqrt(e)
    on = (mag > np.percentile(mag, 85)) & (coh > 0.45) if mode == "loose" else \
         (mag > np.percentile(mag, 93)) & (coh > 0.7)
    return on, which


def render(img, look):
    """img: float RGB (H, W, 3) in 0..1 -> uint8 RGB of the same size."""
    L = {**BASE, **look}
    cw, ch = L["cell"]
    ES = L["edge_set"]
    if L["ramp"] == "mix":
        chars, cov, masks = mixed_table(L)
    else:
        chars, cov = ramp(L["ramp"], L["cell"], L["font"], L["size"], L["fit"])
        masks = atlas(chars + ES + L["dot"], L["cell"], L["font"], L["size"], L["fit"])
    E0, DOT = len(chars), len(chars) + len(ES)

    rgb = cells_of(img, L["cell"])
    b = lum(rgb)
    mx = rgb.max(-1)
    if L["tone"] == "lumamax":                     # a deep red reads as strong as its brightest channel says
        b = 0.5 * b + 0.5 * mx
    if L["sat"]:                                   # saturated color counts toward density
        s_ = (mx - rgb.min(-1)) / np.maximum(mx, 1e-3)
        b = b + L["sat"] * s_ * mx * (1 - b)
    lo, hi = np.percentile(b, [1, 99.5])
    b = np.clip((b - lo) / max(hi - lo, 1e-6), 0, 1) ** L["gamma"]
    # brightness -> the glyph whose measured coverage is nearest the target
    # lift: every cell above the dark threshold starts at least this far up the coverage scale,
    # so the mid-darks get real glyphs (r c v +) instead of thin ': ;'.
    t = b ** L["cover_gamma"]
    if L["lift"]:
        t = np.where(b > L["dark"], L["lift"] + (1 - L["lift"]) * t, 0.0)
    target = t * cov[-1]
    if L["dither"]:
        # Fixed per-cell jitter: neighbouring bright cells alternate between nearby glyphs
        # instead of forming a run of one identical glyph (which reads as a blob under glow).
        rng = np.random.default_rng(7)
        target = target + (rng.random(target.shape) - 0.5) * L["dither"] * cov[-1] * (b > L["dark"])
    idx = np.abs(target[..., None] - cov[None, None, :]).argmin(-1)

    on, which = cell_edges(img, L["cell"], L["edges"])
    if on is not None:
        # A thin edge glyph in a bright cell reads as a hole: keep edges out of the light.
        which = which[:idx.shape[0], :idx.shape[1]]
        on = on[:idx.shape[0], :idx.shape[1]] & (b > 0.08) & (b < L["edge_max"]) \
            & (np.array([c != " " for c in ES])[which])
        idx = np.where(on, E0 + which[:idx.shape[0], :idx.shape[1]], idx)

    hue = (np.broadcast_to(np.array(L["tint"], np.float32), rgb.shape) if L["color"] == "mono"
           else rgb / np.maximum(rgb.max(-1, keepdims=True), 1e-3))
    base = hue * b[..., None] if L["color"] == "mono" else rgb
    if L["stroke"] is None:
        fg = base * L["gain"]                                    # stroke as dark as the cell: doubly dim
    else:
        # Perceived brightness ~ ink coverage x stroke brightness. Keep strokes bright and let
        # coverage carry most of the tone.
        fg = hue * (L["stroke"] + (1 - L["stroke"]) * b)[..., None] * L["gain"]
    if on is not None:
        fg = np.where(on[..., None], fg * 1.25, fg)
    if L["dots"]:
        dark = idx == 0
        idx = np.where(dark, DOT, idx)
        floor = (np.array(L["tint"], np.float32) if L["color"] == "mono" else
                 rgb / np.maximum(rgb.max(-1, keepdims=True), 1e-3)) * 0.16
        fg = np.where(dark[..., None], np.maximum(fg, floor), fg)

    mid = [chars.index(c) for c in "+rcvix" if c in chars]
    render.mid_share = float(np.isin(idx, mid).mean())
    render.last_idx, render.last_chars = idx, chars
    m = masks[idx][..., None]                                   # rows, cols, ch, cw, 1
    bgc = background(base, b, hue, L)
    bg = (bgc * L["bg"])[:, :, None, None, :]
    ink = m * fg[:, :, None, None, :]
    fill = (1 - m) * bg
    render.empty = float((idx == 0).mean() + (idx == DOT).mean()) if True else 0
    render.glyph_share = float(ink.sum() / max(ink.sum() + fill.sum(), 1e-6))
    out = ink + fill
    rows, cols = idx.shape
    out = out.transpose(0, 2, 1, 3, 4).reshape(rows * ch, cols * cw, 3)
    if L["crt"]:
        out = phosphor(out, **L["crt"])
    if L["glow"]:
        h, w, _ = out.shape
        src = Image.fromarray((np.clip(out, 0, 1) * 255).astype(np.uint8))
        for r, wt in ((2, 0.5), (8, 0.5)):
            out = out + L["glow"] * wt * np.asarray(src.filter(ImageFilter.GaussianBlur(r)), np.float32) / 255
    out = out / np.maximum(out.max(-1, keepdims=True), 1)       # hue-preserving clip
    full = np.zeros_like(img)
    full[:out.shape[0], :out.shape[1]] = out
    return (full * 255).astype(np.uint8)


def box(a, r):
    """Box blur along both axes of a float array (H, W[, C]) via cumulative sums."""
    if r < 1:
        return a
    k = 2 * r + 1
    for ax in (0, 1):
        pad = [(0, 0)] * a.ndim; pad[ax] = (r + 1, r)
        c = np.cumsum(np.pad(a, pad, mode="edge"), axis=ax)
        a = (np.take(c, range(k, c.shape[ax]), axis=ax) - np.take(c, range(0, c.shape[ax] - k), axis=ax)) / k
    return a


def gauss(a, sigma):
    """Gaussian approximated by three box passes (Pillow will not blur float images)."""
    r = max(int(round((np.sqrt(12 * sigma ** 2 / 3 + 1) - 1) / 2)), 1)
    return box(box(box(a, r), r), r)


def background(base, b, hue, L):
    """How the cell background is painted: the cell's own color, blurred across neighbors,
    or posterized into a few steps."""
    if L["bg_mode"] == "blur":
        return gauss(base, 1.2)
    if L["bg_mode"] == "poster":
        q = np.floor(b * 5) / 4
        return hue * np.clip(q, 0, 1)[..., None]
    return base


def phosphor(out, strength=1.0, radii=((1.5, 0.6), (4, 0.5), (12, 0.35)), scan=0.0):
    """CRT-like glow: every stroke bleeds light into its surroundings, in its own color.
    Optional scanlines darken every third pixel row."""
    h, w, _ = out.shape
    glow = np.zeros_like(out)
    for r, wt in radii:
        glow += wt * gauss(out, r)
    out = out + strength * glow
    if scan:
        out[2::3] *= 1 - scan
    return out


def tonal_error(src, out, cell):
    """Mean abs difference between source and render luminance, both averaged per cell and
    normalized to their own 1..99.5 percentile range: how faithfully the tones come through."""
    a, b = lum(cells_of(src, cell)), lum(cells_of(out.astype(np.float32) / 255, cell))
    n = lambda x: np.clip((x - np.percentile(x, 1)) / max(np.percentile(x, 99.5) - np.percentile(x, 1), 1e-6), 0, 1)
    return float(np.abs(n(a) - n(b)).mean())


def load(path, size):
    im = Image.open(path).convert("RGB")
    s = max(size[0] / im.width, size[1] / im.height)
    im = im.resize((round(im.width * s), round(im.height * s)), Image.LANCZOS)
    l, t = (im.width - size[0]) // 2, (im.height - size[1]) // 2
    return np.asarray(im.crop((l, t, l + size[0], t + size[1])), np.float32) / 255


def sheet(panels, path, scale=0.5):
    """panels: [(caption, uint8 image)] -> one row, each panel captioned."""
    font = ImageFont.truetype(REGULAR, 26)
    ims = [Image.fromarray(p).resize((int(p.shape[1] * scale), int(p.shape[0] * scale)), Image.LANCZOS) for _, p in panels]
    w, h = sum(i.width for i in ims) + 10 * (len(ims) - 1), max(i.height for i in ims) + 44
    out = Image.new("RGB", (w, h), (24, 24, 28))
    d = ImageDraw.Draw(out); x = 0
    for (cap, _), im in zip(panels, ims):
        d.text((x + 6, 8), cap, fill=(230, 230, 230), font=font)
        out.paste(im, (x, 44)); x += im.width + 10
    out.save(path)
    print(path)


# ---- the looks compared ---------------------------------------------------
NOW = dict()                                                     # what the shorts renderer does today
STEPS = [
    ("1 now", NOW),
    ("2 +bright strokes", dict(stroke=0.45, cover_gamma=0.75)),
    ("3 +ref2 glyphs", dict(stroke=0.45, cover_gamma=0.75, ramp="ref2")),
    ("4 +strict edges", dict(stroke=0.45, cover_gamma=0.75, ramp="ref2", edges="strict")),
    ("5 +bg 20%", dict(stroke=0.45, cover_gamma=0.75, ramp="ref2", edges="strict", bg=0.2)),
    ("6 +dots", dict(stroke=0.45, cover_gamma=0.75, ramp="ref2", edges="strict", bg=0.2, dots=True)),
    ("7 +mono", dict(stroke=0.45, cover_gamma=0.75, ramp="ref2", edges="strict", bg=0.2, dots=True, color="mono")),
    ("8 +thin tall", dict(stroke=0.45, cover_gamma=0.75, ramp="ref2", edges="strict", bg=0.2, dots=True,
                          color="mono", cell=(9, 20), font=REGULAR, size=15)),
]
REF2 = STEPS[-1][1]
COLOR_REF2 = {**REF2, "color": "source"}
BG = [("bg off", {**COLOR_REF2, "bg": 0.0}), ("bg 20%", COLOR_REF2), ("bg 50%", {**COLOR_REF2, "bg": 0.5}),
      ("glow, no bg", {**COLOR_REF2, "bg": 0.0, "glow": 0.9})]
REF3 = dict(cell=(4, 8), font=REGULAR, size=7, ramp="short", edges="none", bg=0.0, color="source", gain=1.7,
            gamma=0.9)


# The fixed reference look (2026-12-11): source color, reference-2 glyphs topped with the
# heavy but evenly inked B and W, strict edges kept out of bright cells, dim dots in the
# darkest cells, brightness from luma and the brightest channel, a light phosphor glow and a
# 10% cell background (zero on black, so a hero on black stays alone).
LOOK = dict(ramp=REF2_SET + "BW", stroke=0.6, gain=1.8, cover_gamma=0.75, tone="lumamax",
            edges="strict", edge_max=0.4, dots=True, bg=0.1, crt=dict(strength=0.6))


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--image", default=str(ROOT / "work" / "koi-pond" / "background.png"))
    p.add_argument("--only", help="run just this experiment (F = the fixed look on every picture)")
    p.add_argument("--ref2", help="a reference frame (picture area only) for experiment A")
    a = p.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    size = (1080, 1440)
    img = load(a.image, size)
    if a.only == "G":
        BR = dict(stroke=0.6, gain=1.8)
        looks = [("control", LOOK), ("brighter", {**LOOK, **BR}),
                 ("luma+max", {**LOOK, "tone": "lumamax"}), ("sat .5", {**LOOK, "sat": 0.5}),
                 ("luma+max +brighter", {**LOOK, **BR, "tone": "lumamax"}),
                 ("sat .5 +brighter", {**LOOK, **BR, "sat": 0.5}),
                 ("L+M +br +font 14", {**LOOK, **BR, "tone": "lumamax", "size": 14}),
                 ("L+M +br +bg 10%", {**LOOK, **BR, "tone": "lumamax", "bg": 0.1})]
        names = ["torii-noon", "torii-sunset", "pond-lantern"]
        rows = []
        for n in names:
            src_ = load(str(ROOT / "images" / f"{n}.png"), size)
            for c, l in looks:
                im = render(src_, l)
                rows.append((n, c, im, tonal_error(src_, im, (8, 12)), render.empty, lum(im.astype(np.float32) / 255).mean()))
        for n in names:
            R = [r for r in rows if r[0] == n]
            sheet([(f"{c} e={e:.3f} empty={em:.0%} mean={m:.2f}", im) for _, c, im, e, em, m in R], OUT / f"G-{n}.png", scale=0.3)
            print(n); [print(f"  {c:22s} e={e:.3f} empty={em:.0%} mean={m:.3f}") for _, c, im, e, em, m in R]
        crops = {"torii-noon": (200, 250, 700, 750), "torii-sunset": (330, 700, 830, 1200)}
        for n, bx in crops.items():
            R = [r for r in rows if r[0] == n]
            sheet([(c, im[bx[1]:bx[3], bx[0]:bx[2]]) for _, c, im, *_ in R], OUT / f"G-{n}-crops.png", scale=1.0)
        return
    if a.only == "I":
        N = {**LOOK, "stroke": 0.6, "gain": 1.8, "tone": "lumamax", "edge_max": 0.4}
        J = {**N, "ramp": "jamo", "fit": True, "edge_set": JAMO_EDGE, "dot": "ㆍ"}
        looks = [("latin 8x12", N),
                 ("jamo 8x12 squeezed", {**J, "font": CJK_BOLD, "size": 12}),
                 ("jamo 12x12", {**J, "font": CJK_BOLD, "cell": (12, 12), "size": 12}),
                 ("jamo 12x12 medium", {**J, "font": CJK_MED, "cell": (12, 12), "size": 12}),
                 ("jamo 16x16", {**J, "font": CJK_BOLD, "cell": (16, 16), "size": 16})]
        for c, l in looks[1:]:
            l = {**BASE, **l}; ch_, cov_ = ramp("jamo", l["cell"], l["font"], l["size"], True)
            print(f"{c:22s} max coverage {cov_[-1]:.2f}  ramp {ch_}")
        print(f"{'latin':22s} max coverage {ramp('ref2', (8, 12), BOLD, 12)[1][-1]:.2f}")
        for n, q in [("torii-sunset", ROOT / "images" / "torii-sunset.png"), ("torii-noon", ROOT / "images" / "torii-noon.png"),
                     ("koi-pond", ROOT / "work" / "koi-pond" / "background.png")]:
            src_ = load(str(q), size)
            R = []
            for c, l in looks:
                im = render(src_, l)
                R.append((f"{c} e={tonal_error(src_, im, (16, 16)):.3f} mean={lum(im.astype(np.float32) / 255).mean():.2f}", im))
            sheet(R, OUT / f"I-{n}.png", scale=0.3)
            bx = {"torii-sunset": (330, 500, 830, 1000), "torii-noon": (200, 250, 700, 750), "koi-pond": (60, 950, 480, 1370)}[n]
            sheet([(t.split(" e=")[0], im[bx[1]:bx[3], bx[0]:bx[2]]) for t, im in R], OUT / f"I-{n}-crops.png", scale=1.0)
        return
    if a.only == "F":
        pics = [ROOT / "work" / "koi-pond" / "background.png"] + sorted((ROOT / "images").glob("*.png"))
        pics = [q for q in pics if not q.name.startswith(("cmp-", "hero-"))]
        F = []
        for q in pics:
            im = render(load(str(q), size), LOOK)
            Image.fromarray(im).save(OUT / f"F-{q.parent.name if q.name == 'background.png' else q.stem}.png")
            F.append((q.parent.name if q.name == "background.png" else q.stem, im))
        sheet(F, OUT / "F-look.png", scale=0.3)
        return

    if a.ref2:
        # Experiment A: recover the reference's per-cell brightness, re-render it our way.
        ref = Image.open(a.ref2).convert("RGB")
        w, h = ref.size
        refimg = np.asarray(ref.resize((w * 2, h * 2), Image.LANCZOS), np.float32) / 255
        cells = Image.fromarray((refimg * 255).astype(np.uint8)).resize((w // 4, h // 10), Image.BOX)
        src = np.asarray(cells.resize((w * 2, h * 2), Image.BILINEAR).filter(ImageFilter.GaussianBlur(4)), np.float32) / 255
        ours = render(src, REF2)
        ref8 = (refimg * 255).astype(np.uint8)
        sheet([("reference", ref8), ("its brightness", (src * 255).astype(np.uint8)),
               (f"ours e={tonal_error(src, ours, (9, 20)):.3f} (ref e={tonal_error(src, ref8, (9, 20)):.3f})", ours)],
              OUT / "A-ref2.png", scale=1.0)

    steps = [(c, render(img, l)) for c, l in STEPS]
    steps = [(f"{c}  e={tonal_error(img, im, (9, 20)):.3f}", im) for c, im in steps]
    sheet(steps, OUT / "B-steps.png", scale=0.4)
    for c, im in steps:
        Image.fromarray(im).save(OUT / f"B-{c.split()[0]}.png")
    sheet([(c, render(img, l)) for c, l in BG], OUT / "B-background.png", scale=0.4)
    sheet([("ref2 mono", render(img, REF2)), ("ref2 color", render(img, COLOR_REF2)),
           ("ref3 fine color", render(img, REF3))], OUT / "B-families.png", scale=0.45)

    CTRL = dict(stroke=0.45, cover_gamma=0.75, ramp="ref2", edges="strict", dots=True, bg=0.0, crt=dict(strength=1.0))
    MIDS = mids = [("control", CTRL), ("gamma .6", {**CTRL, "cover_gamma": 0.6}), ("gamma .5", {**CTRL, "cover_gamma": 0.5}),
            ("lift .15", {**CTRL, "lift": 0.15}), ("lift .25", {**CTRL, "lift": 0.25}),
            ("lift .15 + gamma .6", {**CTRL, "lift": 0.15, "cover_gamma": 0.6})]
    CTRL_HERO = CTRL
    # ---- D: background strength, background method, phosphor glow
    S7 = STEPS[6][1]
    def cap(c, l, im=None):
        im = render(img, l) if im is None else im
        return (f"{c} e={tonal_error(img, im, (8, 12)):.3f} ink={render.glyph_share:.0%}", im)
    sheet([cap(f"bg {int(v*100)}%", {**S7, "bg": v}) for v in (0, .1, .15, .2, .25, .3, .35)], OUT / "D-bg-sweep.png", scale=0.3)
    sheet([cap(f"{m}", {**S7, "bg_mode": m}) for m in ("cell", "blur", "poster")], OUT / "D-bg-mode.png", scale=0.4)
    CRT = {**S7, "bg": 0.0, "crt": dict(strength=1.0)}
    crt_looks = [("bg 20%", S7), ("crt", CRT), ("crt+scan", {**CRT, "crt": dict(strength=1.0, scan=0.35)}),
                 ("crt strong", {**CRT, "crt": dict(strength=1.8)}), ("crt+bg 10%", {**CRT, "bg": 0.1})]
    crt_ims = [cap(c, l) for c, l in crt_looks]
    sheet(crt_ims, OUT / "D-crt.png", scale=0.35)
    box = (60, 950, 480, 1370)
    sheet([(c.split(" e=")[0], im[box[1]:box[3], box[0]:box[2]]) for c, im in crt_ims], OUT / "D-crt-crops.png", scale=1.0)
    # The dramatic case: one glowing hero on black.
    hero_p = ROOT / "work" / "koi-pond" / "hero.png"
    if hero_p.exists():
        h = Image.open(hero_p).convert("RGBA")
        h = h.crop(h.getchannel("A").point(lambda v: 255 if v > 8 else 0).getbbox())
        s_ = 700 / max(h.size); h = h.resize((int(h.width * s_), int(h.height * s_)), Image.LANCZOS)
        canvas = Image.new("RGBA", size, (0, 0, 0, 255)); canvas.alpha_composite(h, ((size[0] - h.width) // 2, (size[1] - h.height) // 2))
        himg = np.asarray(canvas.convert("RGB"), np.float32) / 255
        HC = {**S7, "color": "source", "stroke": 0.55}
        hero_looks = [("bg 20%", HC), ("crt", {**HC, "bg": 0.0, "crt": dict(strength=1.2)}),
                      ("crt+scan", {**HC, "bg": 0.0, "crt": dict(strength=1.2, scan=0.35)})]
        sheet([(c, render(himg, l)) for c, l in hero_looks], OUT / "D-hero.png", scale=0.45)
        sheet([(c, render(himg, l)[500:940, 300:780]) for c, l in hero_looks], OUT / "D-hero-crops.png", scale=1.0)
        HE = {**CTRL_HERO, "stroke": 0.55}
        sheet([(c, render(himg, {**HE, **{k: v for k, v in l.items() if k in ("lift", "cover_gamma")}})[500:940, 300:780])
               for c, l in MIDS], OUT / "E-mid-hero.png", scale=1.0)

    # ---- E: mid-dark curve on the control look (source color, ref2 glyphs, glow)
    chars = ramp("ref2", (8, 12), BOLD, 12)[0]
    E = []
    for c, l in mids:
        im = render(img, l)
        E.append((f"{c} e={tonal_error(img, im, (8, 12)):.3f} mid={render.mid_share:.0%}", im))
    sheet(E, OUT / "E-mid.png", scale=0.3)
    sheet([(c.split(" e=")[0], im[700:1100, 380:800]) for c, im in E], OUT / "E-mid-crops.png", scale=1.0)
    if a.ref2:
        R = [(c, render(src, l)) for c, l in mids]
        sheet([("reference", ref8)] + [(c, im) for c, im in R], OUT / "E-mid-ref2.png", scale=0.4)

    others = [ROOT / "images" / n for n in ("torii-sunset.png", "pond-lantern.png", "torii-noon.png")]
    others = [o for o in others if o.exists()]
    sheet([(o.stem, render(load(o, size), REF2)) for o in others] +
          [(o.stem + " color", render(load(o, size), COLOR_REF2)) for o in others], OUT / "C-others.png", scale=0.3)


if __name__ == "__main__":
    main()
