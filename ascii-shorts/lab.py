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

BASE = dict(cell=(8, 12), font=BOLD, size=12, ramp="short", edges="loose", bg=0.0, dots=False,
            color="source", tint=(0.62, 0.86, 0.85), glow=0.0, gain=1.5, gamma=1.0,
            stroke=None, cover_gamma=1.0)


def atlas(chars, cell, font_path, size):
    cw, ch = cell
    font = ImageFont.truetype(font_path, size)
    masks = []
    for c in chars:
        im = Image.new("L", (cw, ch))
        d = ImageDraw.Draw(im)
        l, t, r, b = d.textbbox((0, 0), c, font=font)
        d.text(((cw - (r - l)) / 2 - l, (ch - (b - t)) / 2 - t), c, fill=255, font=font)
        masks.append(np.asarray(im, np.float32) / 255)
    return np.stack(masks)


def ramp(kind, cell, font_path, size):
    """Glyphs sorted by measured ink coverage, deduplicated so each step is distinct."""
    chars = {"short": SHORT, "long": LONG, "ref2": REF2_SET}[kind]
    m = atlas(chars, cell, font_path, size)
    cov = m.mean((1, 2))
    order = np.argsort(cov, kind="stable")
    out, last = [], -1
    for i in order:
        if cov[i] - last > 0.002 or chars[i] == " ":
            out.append(chars[i]); last = cov[i]
    return "".join(out), np.array([cov[chars.index(c)] for c in out])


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
    chars, cov = ramp(L["ramp"], L["cell"], L["font"], L["size"])
    glyphs = chars + EDGE + "."
    masks = atlas(glyphs, L["cell"], L["font"], L["size"])
    E0, DOT = len(chars), len(chars) + len(EDGE)

    rgb = cells_of(img, L["cell"])
    b = lum(rgb)
    lo, hi = np.percentile(b, [1, 99.5])
    b = np.clip((b - lo) / max(hi - lo, 1e-6), 0, 1) ** L["gamma"]
    # brightness -> the glyph whose measured coverage is nearest the target
    target = b ** L["cover_gamma"] * cov[-1]
    idx = np.abs(target[..., None] - cov[None, None, :]).argmin(-1)

    on, which = cell_edges(img, L["cell"], L["edges"])
    if on is not None:
        on = on[:idx.shape[0], :idx.shape[1]] & (b > 0.08)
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

    m = masks[idx][..., None]                                   # rows, cols, ch, cw, 1
    bg = (base * L["bg"])[:, :, None, None, :]
    out = m * fg[:, :, None, None, :] + (1 - m) * bg
    rows, cols = idx.shape
    out = out.transpose(0, 2, 1, 3, 4).reshape(rows * ch, cols * cw, 3)
    if L["glow"]:
        h, w, _ = out.shape
        src = Image.fromarray((np.clip(out, 0, 1) * 255).astype(np.uint8))
        for r, wt in ((2, 0.5), (8, 0.5)):
            out = out + L["glow"] * wt * np.asarray(src.filter(ImageFilter.GaussianBlur(r)), np.float32) / 255
    out = out / np.maximum(out.max(-1, keepdims=True), 1)       # hue-preserving clip
    full = np.zeros_like(img)
    full[:out.shape[0], :out.shape[1]] = out
    return (full * 255).astype(np.uint8)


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


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--image", default=str(ROOT / "work" / "koi-pond" / "background.png"))
    p.add_argument("--ref2", help="a reference frame (picture area only) for experiment A")
    a = p.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    size = (1080, 1440)
    img = load(a.image, size)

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

    others = [ROOT / "images" / n for n in ("torii-sunset.png", "pond-lantern.png", "torii-noon.png")]
    others = [o for o in others if o.exists()]
    sheet([(o.stem, render(load(o, size), REF2)) for o in others] +
          [(o.stem + " color", render(load(o, size), COLOR_REF2)) for o in others], OUT / "C-others.png", scale=0.3)


if __name__ == "__main__":
    main()
