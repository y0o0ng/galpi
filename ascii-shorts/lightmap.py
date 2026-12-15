"""Where a code scene's lights are, found without measuring by hand.

source.py asks the image model to edit the still scene (its stack composited) into the same
scene at night with its lights on (work/<scene>/night.png). The night darkens everything by
about the same factor, so what stays brighter than that factor predicts is giving off light:
windows, a vending machine's front, a signal's lenses. Things merely colored like light (a
yellow crossing sign) darken with the rest and drop out. The edit keeps the framing, so the
positions hold to a few px.

find(scene) -> lights in frame px: center x, y; box w, h; mask (box-sized); color (the night's);
kind: "lens" (small and round) or "surface"; layer (the topmost one under it). Cached as
work/<scene>/lights.npz.
"""
import json
from collections import deque
import numpy as np
from PIL import Image
from analyze import PW, PH, cover

LUM = np.array([0.299, 0.587, 0.114], np.float32)
NIGHT_PROMPT = (
    "Edit this image into the same scene at night. Keep the exact same framing and keep every object "
    "exactly where it is, with the same size and shape: do not add, remove, move or redraw anything. "
    "The sky becomes a dark night sky and everything that does not give off light becomes dark. Switch on "
    "every light source that would be on at night: the glass of windows glows warm from inside, lit "
    "machines and signs glow, signal lamps glow, any lamp or lantern glows. Nothing else glows.")


def still(spec, work):
    """The stack composited at the images' own size: what the night edit starts from."""
    im = None
    for k in spec["stack"]:
        layer = Image.open(work / f"{k}.png").convert("RGBA")
        im = layer if im is None else (im.alpha_composite(layer) or im)
    return im.convert("RGB")


def components(mask, min_px):
    lab = np.zeros(mask.shape, np.int32)
    out = []
    for y0, x0 in zip(*np.nonzero(mask)):
        if lab[y0, x0]:
            continue
        n = len(out) + 1
        q = deque([(y0, x0)]); lab[y0, x0] = n; pts = []
        while q:
            y, x = q.popleft(); pts.append((y, x))
            for v, u in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
                if 0 <= v < mask.shape[0] and 0 <= u < mask.shape[1] and mask[v, u] and not lab[v, u]:
                    lab[v, u] = n; q.append((v, u))
        out.append(np.array(pts))
    return [p for p in out if len(p) >= min_px]


def find(scene, work, rise=0.2, level=0.35, min_px=40, min_side=6):
    cache = work / "lights.npz"
    if cache.exists():
        return json.loads(str(np.load(cache, allow_pickle=True)["lights"]))
    load = lambda im: np.asarray(cover(im, PW, PH), np.float32) / 255
    day, night = load(still(scene.spec, work)), load(Image.open(work / "night.png").convert("RGB"))
    solid = scene.cover > 0.5                                   # lights live on the layers, not the sky
    ld, ln = day @ LUM, night @ LUM
    if not solid.any():                                         # sky only: no lights, and no median to take
        np.savez(cache, lights="[]")
        return []
    g = float(np.median(ln[solid] / np.maximum(ld[solid], 0.03)))   # how much the night darkened things
    mask = solid & (ln - g * ld > rise) & (ln > level)
    lights = []
    for p in components(mask, min_px):
        y, x = p[:, 0], p[:, 1]
        x0, y0, w, h = int(x.min()), int(y.min()), int(x.max() - x.min() + 1), int(y.max() - y.min() + 1)
        if min(w, h) < min_side:                                # rails, road lines: thin, not lights
            continue
        m = np.zeros((h, w), bool); m[y - y0, x - x0] = True
        fill, aspect = len(p) / (w * h), w / h
        # a lens is small and round: a disc fills pi/4 of its box; a pane fills nearly all of it
        kind = "lens" if 0.75 < aspect < 1.33 and 0.6 < fill < 0.82 and max(w, h) < 0.06 * PW else "surface"
        layer = next((k for k in reversed(scene.above) if scene.layer_alpha[k][int(y.mean()), int(x.mean())] > 0.5),
                     scene.above[-1])
        lights.append(dict(x=float(x.mean()), y=float(y.mean()), x0=x0, y0=y0, w=w, h=h, px=len(p),
                           color=[float(c) for c in night[y, x].mean(0)], kind=kind, layer=layer,
                           mask=m.tolist()))
    print(f"lightmap: night darkens x{g:.2f}; {len(lights)} lights "
          f"({sum(L['kind'] == 'lens' for L in lights)} lens, {sum(L['kind'] == 'surface' for L in lights)} surface)")
    np.savez(cache, lights=json.dumps(lights))
    return lights


def hue_of(color):
    """A coarse name for a light's color: red, warm, cool or white."""
    c = np.array(color); mx, mn = c.max(), c.min()
    if mx - mn < 0.15 * mx:
        return "white"
    r, g, b = c
    if r >= g and r >= b:
        return "red" if g < 0.55 * r else "warm"
    return "cool"
