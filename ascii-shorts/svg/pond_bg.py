"""V3: the generated background (work/svg-koi/ref-background.png) + the SVG koi school, pads/lotus cut from the background on top.

    nice -n 19 .venv/bin/python svg/pond_bg.py --outdir work/svg-koi/v3 [--debug]

Layers (bottom to top): background | koi shadows | koi (tinted by the local water colour, softened by depth) |
the background's own bright water highlights drawn again over the koi | pads/lotus cut out with the cleaned material mask.
Passes: id 0 water, 2 koi, 3 pad/lotus; N = koi normals from the SVG height mode, 0 elsewhere (also under pads and under strong highlights).
"""
import argparse
import io
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np  # noqa: E402
from PIL import Image, ImageFilter  # noqa: E402
import kit  # noqa: E402
import koi_pond as kp  # noqa: E402

W, H = 1080, 1440
HERE = os.path.dirname(os.path.abspath(__file__))
REF = os.path.join(HERE, "..", "work", "svg-koi")
CROP_TOP = 60          # scaled bg is 1080x1620; keep rows 60..1500 (top-left glare stays, big lotus at the bottom stays)
LIGHT = (-1.0, -1.0)

# koi: no golden one. depth 0 = shallow, 1 = deep.
SCHOOL = [
    dict(cx=560, cy=690, L=330, angle=-20, pattern="orange", bend=0.5, seed=31, depth=0.25),
    dict(cx=300, cy=860, L=290, angle=195, pattern="kohaku", bend=0.7, seed=23, depth=0.45),
    dict(cx=845, cy=930, L=300, angle=125, pattern="orange", bend=-0.5, seed=22, depth=0.6),
    dict(cx=640, cy=380, L=260, angle=70, pattern="kohaku", bend=-0.6, seed=24, depth=0.75),
    dict(cx=380, cy=420, L=250, angle=-55, pattern="pale", bend=0.4, seed=25, depth=0.9),
]


def load_bg():
    im = Image.open(os.path.join(REF, "ref-background.png")).convert("RGB")
    s = W / im.width
    im = im.resize((W, round(im.height * s)), Image.LANCZOS)
    return np.asarray(im.crop((0, CROP_TOP, W, CROP_TOP + H))).astype(np.float64) / 255


def minmax(m, r, mx):
    im = Image.fromarray((m * 255).astype(np.uint8))
    f = ImageFilter.MaxFilter if mx else ImageFilter.MinFilter
    return np.asarray(im.filter(f(2 * r + 1))) > 127


def load_mask(bg):
    im = Image.open(os.path.join(REF, "ref-material.png")).convert("RGB")
    im = im.resize((W, round(im.height * W / im.width)), Image.LANCZOS)
    a = np.asarray(im.crop((0, CROP_TOP, W, CROP_TOP + H))).astype(np.float64)
    pad = a[:, :, 2] < 128                              # snap: green (B low) = pad/lotus, cyan = water
    pad = minmax(minmax(pad, 2, False), 2, True)         # open: kills specks and thin cyan-ish slivers
    pad = minmax(minmax(pad, 3, True), 3, False)         # close: fills pinholes
    # the lotus silhouette of the map is coarser than the petals: add pink petal pixels (and the yellow centre) next to the mask
    pink = (bg[:, :, 0] - bg[:, :, 1] > 0.10) & (bg[:, :, 0] > 0.55) & (bg[:, :, 2] > bg[:, :, 1] - 0.03)
    ctr = (bg[:, :, 0] > 0.75) & (bg[:, :, 1] > 0.45) & (bg[:, :, 1] < 0.8) & (bg[:, :, 2] < 0.3)   # the lotus centre
    pad = pad | (pink & minmax(pad, 14, True)) | (ctr & minmax(pad, 4, True))
    return minmax(minmax(pad, 2, True), 2, False)


def blur(a, s):
    if a.ndim == 3:
        return np.stack([kp.blur(a[:, :, c], s) for c in range(a.shape[2])], -1)
    return kp.blur(a, s)


def lum(c):
    return c @ np.array([0.299, 0.587, 0.114])


def to_img(a):
    return Image.fromarray(np.clip(a * 255 + 0.5, 0, 255).astype(np.uint8))


def render_rgba(inner, filt=""):
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">{filt}{inner}</svg>'
    im = Image.open(io.BytesIO(bytes(kp.render(svg)))).convert("RGBA")
    return np.asarray(im).astype(np.float64) / 255


def koi_svg(k, i, mode):
    return kit.koi(k["cx"], k["cy"], k["L"], k["angle"], k["pattern"], k["bend"], k["seed"], mode=mode, uid=str(i), light=LIGHT)


def render_flat(kois, mode):
    inner = "".join(koi_svg(k, i, mode) for i, k in enumerate(kois))
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}"' + \
          (' shape-rendering="crispEdges">' if mode == "ids" else ">") + f'<rect width="100%" height="100%" fill="#000"/>{inner}</svg>'
    return np.asarray(Image.open(io.BytesIO(bytes(kp.render(svg)))).convert("RGB"))[:, :, 0]


def hexc(c):
    return "#%02x%02x%02x" % tuple(int(round(v * 255)) for v in c)


STRONG = 0.12


def highlights(bg, water, hl_gain=1.0):
    """The background's own highlights: brighter than the heavily blurred water, inside the water mask.
    Returns (hl, delta): hl 0..1 strength map (1 = a clearly bright stroke), delta = per-channel excess over the local water colour."""
    L = lum(bg)
    wf = water.astype(np.float64)
    den = np.maximum(blur(wf, 7), 1e-3)[:, :, None]
    local = blur(bg * wf[:, :, None], 7) / den                      # the water colour without the fine lines
    delta = np.clip(bg - local, 0, None) * wf[:, :, None]             # what is brighter than its surroundings, per channel
    dl = np.clip(L - lum(local), 0, None) * wf                        # brightness excess
    hl = np.clip(dl / 0.09, 0, 1) ** 0.85
    return np.clip(hl * hl_gain, 0, 1), delta



def build(outdir, sticker_too=True, debug=False, hl_gain=1.0, hl_thresh=0.045):
    t0 = time.time()
    bg = load_bg()
    pad = load_mask(bg)
    water = ~pad
    kois = sorted(SCHOOL, key=lambda k: -k["depth"])      # deepest first

    hl, delta = highlights(bg, water, hl_gain)

    pad_a = blur(pad.astype(np.float64), 0.7)[:, :, None]           # slightly feathered edge

    # --- per-koi coverage and local water colour
    cov, tint = [], []
    for i, k in enumerate(kois):
        c = render_flat([k], "ids")[:, :] > 0
        cov.append(c)
        ring = minmax(c.astype(np.float64), 30, True) & water
        ring &= ~minmax(c.astype(np.float64), 6, True)
        tint.append(bg[ring].mean(0) if ring.sum() > 50 else bg[water].mean(0))

    def comp(dst, rgb, a):
        return dst * (1 - a[:, :, None]) + rgb * a[:, :, None]

    def make(under_water):
        img = bg.copy()
        ids = np.zeros((H, W), np.uint8)
        strong = [None] * len(kois)
        if under_water:
            for i, k in enumerate(kois):
                off = 12 + 26 * k["depth"]
                sh = koi_svg(k, i, "shadow")
                a = render_rgba(f'<g transform="translate({off*0.8:.1f},{off:.1f})" opacity="{0.38+0.12*k["depth"]:.2f}" filter="url(#ksh)">{sh}</g>',
                                '<defs><filter id="ksh" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="8"/></filter></defs>')[:, :, 3]
                sc = np.array([0.02, 0.10, 0.12])
                img = comp(img, np.broadcast_to(sc, img.shape), a * (1 - hl * 0.5))
        for i, k in enumerate(kois):
            d = k["depth"]
            if under_water:
                tc = hexc(tint[i] * 0.85)
                filt = (f'<defs><filter id="uw" x="-25%" y="-25%" width="150%" height="150%" color-interpolation-filters="sRGB">'
                        f'<feColorMatrix type="saturate" values="{1.05-0.3*d:.2f}" result="a"/>'
                        f'<feGaussianBlur in="a" stdDeviation="{0.8+1.5*d:.2f}" result="b"/>'
                        f'<feFlood flood-color="{tc}" flood-opacity="{0.10+0.38*d:.2f}" result="c"/>'
                        f'<feComposite in="c" in2="b" operator="in" result="e"/>'
                        f'<feMerge><feMergeNode in="b"/><feMergeNode in="e"/></feMerge></filter></defs>')
                r = render_rgba(f'<g filter="url(#uw)">{koi_svg(k, i, "color")}</g>', filt)
            else:
                r = render_rgba(koi_svg(k, i, "color"))
            a = r[:, :, 3]
            img = comp(img, r[:, :, :3], a)
            kid = render_flat([k], "ids") > 0
            ids[kid] = 2
            if under_water:
                s = np.clip(hl * (0.35 + 0.6 * d) * a, 0, 1)           # strength rises with depth, only on this koi
                g = (0.9 + 1.3 * d) * a[:, :, None]
                img = np.clip(img + delta * g * 1.6 + (hl * s)[:, :, None] * 0.12, 0, 1)
                st = (hl * (0.40 + 0.9 * d) > STRONG) & kid
                ids[st] = 0
        # pads/lotus on top
        img = img * (1 - pad_a) + bg * pad_a
        ids[pad] = 3
        return img, ids

    out = {}
    for name, uw in (("school", True), ("school-sticker", False)):
        if name.endswith("sticker") and not sticker_too:
            continue
        img, ids = make(uw)
        # normal: koi height, masked to koi ids
        hsvg = ('<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d"><rect width="100%%" height="100%%" fill="#000"/>%s</svg>' %
                (W, H, "".join(koi_svg(k, i, "height") for i, k in enumerate(kois))))
        g = np.asarray(Image.open(io.BytesIO(bytes(kp.render(hsvg)))).convert("RGB"))[:, :, 0].astype(np.float64)
        h = blur(g * kit.HEIGHT_PX_PER_LEVEL, 1.6)
        n8, n = kp.make_normal(h, ids)
        n8[ids != 2] = 0
        out[name] = (img, ids, n8)
    os.makedirs(outdir, exist_ok=True)
    for name, (img, ids, n8) in out.items():
        to_img(img).save(os.path.join(outdir, name + ".png"))
        Image.fromarray(ids).save(os.path.join(outdir, name + "-I.png"))
        Image.fromarray(n8).save(os.path.join(outdir, name + "-N.png"))
    json.dump(kp.CAMERA, open(os.path.join(outdir, "camera.json"), "w"))
    # stats
    koiall = np.zeros((H, W), bool)
    for c in cov:
        koiall |= c
    img_uw, ids_uw, _ = out["school"]
    ids_st = out["school-sticker"][1]
    kv = (ids_st == 2).sum()
    print(f"koi area (visible, sticker) {kv}px; under-water id2 {(ids_uw==2).sum()}px; "
          f"water-id share of koi area {100*(1-(ids_uw==2).sum()/kv):.1f}%")
    print(f"pad share {100*pad.mean():.1f}%  total {time.time()-t0:.1f}s")
    if debug:
        Image.fromarray((pad * 255).astype(np.uint8)).save(os.path.join(outdir, "debug-padmask.png"))
        Image.fromarray((hl * 255).astype(np.uint8)).save(os.path.join(outdir, "debug-highlights.png"))
        to_img(bg).save(os.path.join(outdir, "debug-bgcrop.png"))
    return bg, pad, hl, kois, out


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--outdir", default=os.path.join(REF, "v3"))
    ap.add_argument("--debug", action="store_true")
    a = ap.parse_args()
    build(a.outdir, debug=a.debug)
