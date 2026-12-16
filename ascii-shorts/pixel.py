"""Pixel-art output of a Blender render: a small palette per material, scaled up with nearest neighbour, the
code panel (encode.CodePanel, the preset's panel config) under it.

python pixel.py <render.png> --out <png> [--ids <I.png>] [--hdr <L.png>] [--scale 3] [--frames 4]

The render is made at 360x480 directly (blender/tram_stop.py --size 360x480, ortho 12 units = 30 px per unit, so one
voxel is 3 px) and nothing is resampled but by the integer scale: 360x480 x3 = 1080x1440.

Palette: not one median cut over the frame. With --ids (the object index pass at the same size) every material
group gets its own small ramp, cut from only its own pixels (PIL median cut, no dithering, deterministic) and its
pixels snap only to it, so a sky does not borrow the tram's greens. With --hdr (the luminance pass) the pixels that
are light themselves (linear luminance above LIGHT) form one more group, whatever they belong to: windows, lamps,
the headlight, the moon. GROUPS is the budget per group, 64 colours at most in all.
"""
import argparse, pathlib
import numpy as np
from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parent
W, H = 1080, 1920
HDR_SCALE = 8.0                         # blender/common.py: the L pass is linear luminance / 8
LIGHT = 1.0                             # linear luminance above which a pixel counts as a light
# group -> (object ids it takes, colours); id 0 is the world (sky), 9 moon and stars, 10 sea, as in blender/tram_stop.py
GROUPS = {"sky": ((0, 9), 3), "sea": ((10,), 4), "ground": ((1,), 9), "rails": ((2,), 2), "tram": ((3,), 10),
          "people": ((4,), 6), "poles": ((5,), 3), "tree": ((6,), 9), "houses": ((7,), 7), "props": ((8,), 2)}
LIGHTS = 8


def median_cut(rgb, n):
    """At most n palette colours of an (m, 3) uint8 array: PIL's median cut over its pixels, no dithering."""
    if len(rgb) == 0:
        return np.zeros((0, 3), np.uint8)
    q = Image.fromarray(rgb.reshape(-1, 1, 3)).quantize(colors=n, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
    pal = np.array(q.getpalette()[:3 * n], np.uint8).reshape(-1, 3)
    return pal[np.unique(np.asarray(q))]


def snap(rgb, pal):
    """Nearest palette colour (euclidean in sRGB) for every row of an (m, 3) array."""
    d = ((rgb[:, None, :].astype(np.int32) - pal[None].astype(np.int32)) ** 2).sum(-1)
    return pal[d.argmin(1)]


def quantize(img, ids=None, lum=None):
    """The render with every material group on its own ramp. Returns (image, {group: palette})."""
    if ids is None:
        flat = img.reshape(-1, 3)
        pal = median_cut(flat, sum(n for _, n in GROUPS.values()) + LIGHTS)
        return snap(flat, pal).reshape(img.shape), {"all": pal}
    flat, idf = img.reshape(-1, 3), ids.reshape(-1)
    out = np.zeros_like(flat)
    taken = np.zeros(len(flat), bool)
    pals = {}
    if lum is not None:
        sel = lum.reshape(-1) > LIGHT
        pals["lights"] = median_cut(flat[sel], LIGHTS)
        out[sel] = snap(flat[sel], pals["lights"]); taken |= sel
    for name, (kinds, n) in GROUPS.items():
        sel = np.isin(idf, kinds) & ~taken
        if sel.any():
            pals[name] = median_cut(flat[sel], n)
            out[sel] = snap(flat[sel], pals[name]); taken |= sel
    rest = ~taken                                   # an id no group names: the nearest of every colour so far
    if rest.any():
        allp = np.unique(np.concatenate(list(pals.values())), axis=0)
        out[rest] = snap(flat[rest], allp)
    return out.reshape(img.shape), pals


def main():
    p = argparse.ArgumentParser()
    p.add_argument("render")
    p.add_argument("--out", required=True)
    p.add_argument("--ids")
    p.add_argument("--hdr")
    p.add_argument("--scale", type=int, default=3)
    p.add_argument("--frames", type=int, default=4)
    p.add_argument("--preset", default="default")
    a = p.parse_args()
    img = np.asarray(Image.open(a.render).convert("RGB"))
    ids = lum = None
    if a.ids:
        ids = np.asarray(Image.open(a.ids)).astype(np.int64)      # 16-bit: the pixel value is the object id
        if ids.shape != img.shape[:2]:
            raise SystemExit(f"{a.ids}: {ids.shape}, the render is {img.shape[:2]}")
    if a.hdr:
        lum = np.asarray(Image.open(a.hdr)).astype(np.float32) / 65535 * HDR_SCALE
        if lum.shape != img.shape[:2]:
            raise SystemExit(f"{a.hdr}: {lum.shape}, the render is {img.shape[:2]}")
    px, pals = quantize(img, ids, lum)
    big = np.repeat(np.repeat(px, a.scale, 0), a.scale, 1)
    ph = big.shape[0]
    from scene import load_preset
    from encode import CodePanel
    preset = load_preset(a.preset)
    panel = CodePanel(W, H - ph, preset["panel"], a.frames).render(0)
    out = np.concatenate([big, panel])
    assert out.shape == (H, W, 3), out.shape
    Image.fromarray(out).save(a.out)
    used = len(np.unique(px.reshape(-1, 3), axis=0))
    print(f"{sum(len(v) for v in pals.values())} palette entries ({', '.join(f'{k} {len(v)}' for k, v in pals.items())}), {used} distinct colours in the image, {a.out}")


if __name__ == "__main__":
    main()
