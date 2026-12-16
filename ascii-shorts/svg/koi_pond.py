"""SVG koi pond scene: assembles the parts of kit.py. scene(frame, mode, **variant) -> SVG string (1080x1440).

    python svg/koi_pond.py --variant school --out work/svg-koi/v2/school.png --ids work/svg-koi/v2/school-I.png \
        --normal work/svg-koi/v2/school-N.png [--sticker]

Three passes of the same scene (same transforms): "color" (the picture), "ids" (flat grey = part id, 0 = water) and
"height" (grey height field, 0.5 px per level; turned into the normal pass N.png by make_normal). In the under-water
treatment the bright surface-caustic strokes and big glints write the water id (0) over the koi in the id pass, so those
cells (and the normal pass derived from the id mask) show water instead of koi.
"""
import argparse
import math
import os
import random
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np  # noqa: E402
import kit  # noqa: E402

W, H = 1080, 1440

# ---------------------------------------------------------------- layout constants (later: the timeline goes here)
SUN = (170, 60)
LIGHT = (-1.0, -1.0)            # direction the light comes from (top left)
# pads: x, y, r, rot, curl, seed
PADS = [
    (146, 112, 78, 200, 0.0), (262, 190, 44, 20, 0.0), (330, 50, 24, 100, 0.0), (45, 160, 34, 60, 0.0), (20, 20, 40, 10, 0.0),
    (292, 282, 46, 310, 0.0), (222, 330, 32, 40, 0.0), (232, 428, 62, 140, 0.0), (135, 495, 66, 330, 0.0), (55, 405, 76, 250, 0.6),
    (12, 305, 50, 80, 0.0), (65, 855, 66, 20, 0.0), (15, 945, 48, 170, 0.0), (150, 995, 30, 300, 0.0), (20, 760, 30, 220, 0.0),
    (240, 1140, 125, 200, 0.9), (30, 1095, 62, 100, 0.4), (360, 1325, 72, 330, 0.0), (330, 1235, 64, 60, 0.0), (110, 1410, 92, 20, 0.5),
    (290, 1470, 60, 160, 0.0), (465, 1450, 80, 120, 0.0), (722, 1425, 98, 15, 0.7), (570, 1370, 40, 280, 0.0), (620, 1300, 36, 80, 0.0),
    (980, 1403, 118, 250, 0.9), (870, 1440, 60, 330, 0.0), (728, 1335, 54, 190, 0.0), (785, 1235, 50, 340, 0.0), (815, 1170, 34, 100, 0.0),
    (833, 90, 68, 10, 0.0), (726, 136, 62, 190, 0.0), (760, 238, 40, 250, 0.0), (955, 327, 48, 40, 0.0), (985, 235, 105, 60, 0.9),
    (1005, 118, 76, 210, 0.7), (835, 268, 15, 0, 0.0), (1045, 345, 30, 130, 0.0), (620, 28, 44, 100, 0.0), (700, 15, 30, 310, 0.0),
    (944, 750, 62, 5, 0.0), (1044, 675, 40, 320, 0.0), (1055, 845, 62, 120, 0.3), (975, 845, 42, 240, 0.0), (950, 1018, 78, 355, 0.0),
    (1030, 1100, 80, 60, 0.6), (1050, 940, 26, 10, 0.0), (1060, 985, 24, 150, 0.0), (775, 1058, 32, 40, 0.0), (850, 1060, 28, 200, 0.0),
    (1060, 1250, 46, 300, 0.0), (440, 1245, 34, 20, 0.0), (160, 1185, 40, 150, 0.0),
]
# lotus flowers: x, y, r, rot ; buds: x, y, r, rot
LOTUS = [(158, 1318, 118, 8), (116, 264, 56, -10), (847, 158, 42, 14), (934, 1213, 82, -8)]
BUDS = [(93, 1050, 26, 4), (815, 1288, 22, 8), (881, 36, 14, -4)]
OPEN = (540, 720, 300, 560)      # open centre ellipse (cx, cy, rx, ry): nothing placed here by the generated fill

VARIANTS = {
    "big": [dict(cx=540, cy=720, L=760, angle=-20, pattern="gold", bend=0.6, seed=11, depth=0.35)],
    "school": [
        dict(cx=520, cy=650, L=430, angle=-15, pattern="gold", bend=0.5, seed=21, depth=0.25),
        dict(cx=720, cy=1010, L=280, angle=140, pattern="orange", bend=-0.5, seed=22, depth=0.55),
        dict(cx=340, cy=1000, L=290, angle=200, pattern="kohaku", bend=0.7, seed=23, depth=0.45),
        dict(cx=770, cy=360, L=260, angle=70, pattern="kohaku", bend=-0.6, seed=24, depth=0.7),
        dict(cx=380, cy=360, L=240, angle=-55, pattern="pale", bend=0.4, seed=25, depth=0.85),
        dict(cx=300, cy=740, L=250, angle=105, pattern="orange", bend=0.5, seed=26, depth=0.6),
    ],
}


def sunw(x, y):
    return max(0.0, 1 - math.hypot(x - SUN[0], (y - SUN[1]) * 0.7) / 800)


def pad_color(x, y, rnd):
    s = sunw(x, y)
    if s > 0.5:
        return "gold"
    if s > 0.3:
        return "lime"
    return rnd.choice(["green", "green", "dark", "lime"])


def uw_filters(kois):
    """Under-water colour treatment per depth: desaturate, soften, tint toward the water colour."""
    out = ["<defs>"]
    for i, k in enumerate(kois):
        d = k["depth"]
        out.append(
            f'<filter id="uw{i}" x="-25%" y="-25%" width="150%" height="150%" color-interpolation-filters="sRGB">'
            f'<feColorMatrix type="saturate" values="{1.1-0.25*d:.2f}" result="a"/>'
            f'<feGaussianBlur in="a" stdDeviation="{0.9+1.6*d:.2f}" result="b"/>'
            f'<feFlood flood-color="#0f6a66" flood-opacity="{0.05+0.26*d:.2f}" result="c"/>'
            f'<feComposite in="c" in2="b" operator="in" result="e"/>'
            f'<feMerge><feMergeNode in="b"/><feMergeNode in="e"/></feMerge></filter>')
    out.append('<filter id="ksh" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="7"/></filter>')
    out.append("</defs>")
    return "".join(out)


STROKES = kit.surface_strokes(W, H, 9, SUN)
GLINT_CUTS = [(x, y, s) for (x, y, s, _) in kit.glint_list(W, H, 3, 70, SUN) if s >= 6]


def scene(frame=0, mode="color", variant="school", sticker=False, layers=None):
    """Whole picture as an SVG string. layers: optional set of names to draw (water, koi, pads, lotus ...)."""
    on = (lambda n: layers is None or n in layers)
    kois = sorted(VARIANTS[variant], key=lambda k: -k["depth"])      # deepest first
    ids = mode == "ids"
    height = mode == "height"
    flat = ids or height
    parts = []

    def koi_part(i, k, m):
        return kit.koi(k["cx"], k["cy"], k["L"], k["angle"], k["pattern"], k["bend"], k["seed"], mode=m, uid=f"{i}", light=LIGHT)

    parts.append(kit.water(W, H, mode, SUN) if on("water") else "")
    if not flat:
        parts.append(kit.ripples(W, H, 5, "floor", SUN, mode) if on("floor") else "")
        parts.append(uw_filters(kois))
    if on("koi") and not sticker:
        if not flat:
            for i, k in enumerate(kois):
                off = 12 + 26 * k["depth"]
                sh = koi_part(i, k, "shadow")
                parts.append(f'<g transform="translate({off*0.8:.1f},{off:.1f})" opacity="{0.30+0.1*k["depth"]:.2f}" filter="url(#ksh)">{sh}</g>')
        for i, k in enumerate(kois):
            body = koi_part(i, k, mode)
            parts.append(body if flat else f'<g filter="url(#uw{i})">{body}</g>')
            if ids:                                   # water id along the bright ripples/glints, deeper koi get wider cuts
                parts.append(kit.ripple_cut(STROKES, k["depth"], GLINT_CUTS))
    if not flat:
        if on("surface"):
            parts.append(kit.ripples(W, H, 9, "surface", SUN, mode, STROKES))
        if on("glare"):
            parts.append(kit.sun_glare(W, H, SUN[0], SUN[1], mode))
            parts.append(kit.bokeh(W, H, 5, 34, SUN, mode))
            parts.append(kit.glints(W, H, 3, 70, SUN, mode))
    if on("koi") and sticker:
        for i, k in enumerate(kois):
            parts.append(koi_part(i, k, mode))
    # pads and lotus above the water, crisp
    rnd = random.Random(7)
    if on("pads"):
        for i, (x, y, r, rot, curl) in enumerate(PADS):
            parts.append(kit.lily_pad(x, y, r, rot, pad_color(x, y, rnd), 100 + i, curl, mode=mode, uid=f"{i}", sun=LIGHT))
    if on("lotus"):
        for i, (x, y, r, rot) in enumerate(BUDS):
            parts.append(kit.lotus(x, y, r, rot, 300 + i, bud=True, mode=mode, uid=f"b{i}", sun=LIGHT))
        for i, (x, y, r, rot) in enumerate(LOTUS):
            parts.append(kit.lotus(x, y, r, rot, 200 + i, mode=mode, uid=f"f{i}", sun=LIGHT))
    head = f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}"' + \
           (' shape-rendering="crispEdges">' if ids else ">")
    bg = '<rect width="100%" height="100%" fill="#000"/>' if flat else ""
    return head + bg + "".join(parts) + "</svg>"


def render(svg, w=W, h=H):
    import resvg_py
    return resvg_py.svg_to_bytes(svg_string=svg, width=w, height=h)


def save_ids(svg, path):
    import io
    from PIL import Image
    im = Image.open(io.BytesIO(render(svg))).convert("RGB")
    Image.fromarray(__import__("numpy").asarray(im)[:, :, 0]).save(path)


def blur(a, sigma):
    r = int(3 * sigma + 1)
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma) ** 2)
    k /= k.sum()
    for ax in (0, 1):
        p = np.pad(a, [(r, r) if i == ax else (0, 0) for i in range(2)], mode="edge")
        n = a.shape[ax]
        a = sum(k[j] * (p[j:j + n, :] if ax == 0 else p[:, j:j + n]) for j in range(len(k)))
    return a


def height_field(svg, sigma=1.6):
    """Height in pixels from the height pass (red channel x pixels per level), lightly smoothed."""
    import io
    from PIL import Image
    g = np.asarray(Image.open(io.BytesIO(render(svg))).convert("RGB"))[:, :, 0].astype(np.float64)
    return blur(g * kit.HEIGHT_PX_PER_LEVEL, sigma)


def make_normal(h, ids):
    """Normal pass from a height field h (pixels, image rows downward): n ~ (-dh/dx, +dh/dy_img, 1) in view space
    (x right, y up, z to the camera), stored as sRGB(n * 0.5 + 0.5) in 8 bits; pixels with id 0 (water) stay (0, 0, 0)."""
    gy, gx = np.gradient(h)
    n = np.stack([-gx, gy, np.ones_like(h)], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    v = n * 0.5 + 0.5
    enc = np.where(v <= 0.0031308, v * 12.92, 1.055 * np.power(np.clip(v, 0, 1), 1 / 2.4) - 0.055)
    out = np.round(enc * 255).astype(np.uint8)
    out[ids == 0] = 0
    return out, n


CAMERA = {"rotation": [[1, 0, 0], [0, 1, 0], [0, 0, 1]]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--frame", type=int, default=0)
    ap.add_argument("--variant", default="school", choices=list(VARIANTS))
    ap.add_argument("--sticker", action="store_true")
    ap.add_argument("--layers", default=None, help="comma list: water,floor,koi,surface,glare,pads,lotus")
    ap.add_argument("--out", default=None)
    ap.add_argument("--ids", default=None)
    ap.add_argument("--svg", default=None)
    ap.add_argument("--normal", default=None, help="write the normal pass (needs the id pass: pass --ids too) and camera.json next to it")
    ap.add_argument("--height", default=None, help="also write the height field as a grey PNG (debug)")
    a = ap.parse_args()
    layers = set(a.layers.split(",")) if a.layers else None
    if a.out or a.svg:
        t = time.time()
        svg = scene(a.frame, "color", a.variant, a.sticker, layers)
        if a.svg:
            open(a.svg, "w").write(svg)
        if a.out:
            open(a.out, "wb").write(bytes(render(svg)))
            print(f"color {a.out} {time.time()-t:.2f}s")
    if a.ids:
        t = time.time()
        save_ids(scene(a.frame, "ids", a.variant, a.sticker, layers), a.ids)
        print(f"ids {a.ids} {time.time()-t:.2f}s")
    if a.normal:
        import json
        from PIL import Image
        t = time.time()
        ids = np.asarray(Image.open(a.ids))
        h = height_field(scene(a.frame, "height", a.variant, a.sticker, layers))
        n8, _ = make_normal(h, ids)
        Image.fromarray(n8).save(a.normal)
        if a.height:
            Image.fromarray(np.clip(h * 2, 0, 255).astype(np.uint8)).save(a.height)
        json.dump(CAMERA, open(os.path.join(os.path.dirname(os.path.abspath(a.normal)), "camera.json"), "w"))
        print(f"normal {a.normal} {time.time()-t:.2f}s")


if __name__ == "__main__":
    main()
