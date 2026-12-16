"""Pixel-art output of a Blender render: the diorama graded apart from its background, scaled up with nearest
neighbour, the code panel (encode.CodePanel, the preset's panel config) under it.

python pixel.py <render.png> --out <png> --ids <I.png> [--scene <json>] [--palette <png>] [--scale 3] [--frames 4]

The render is made at the pixel size directly (blender/tram_stop.py at 360 px wide, a 2:1 camera on which a voxel's
horizontal edge spans exactly 2 px, the narrowest pixel filter) and nothing is resampled but by the integer scale.

The look of pixel art comes from the hard pixel grid (the camera and filter), not from fewer colours: a median cut
of a rendered frame mashed small figures into one brown, turned render noise into speckles, banded the lamp pools,
and a palette cut anew every frame flickers. So the colours stay; what the owner asked for is the background
(world, moon and stars, sea: BACKGROUND ids) kept apart from the diorama, which alone is graded (saturation, then
contrast about mid grey; the scene file's "pixel": {"grade": [s, c]}) so it stands off the night. --palette snaps to
a fixed palette (the colours of a png) instead, the same for every frame of a video.
"""
import argparse, json, pathlib
import numpy as np
from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parent
W, H = 1080, 1920
BACKGROUND = (0, 9, 10)                 # object ids: 0 the world (sky), 9 moon and stars, 10 sea, as in blender/tram_stop.py
GRADE = (1.35, 1.15)                    # saturation, contrast of the diorama


def grade(rgb, sat, con):
    """An (m, 3) uint8 array with saturation scaled about each pixel's grey, then contrast about mid grey."""
    x = rgb.astype(np.float32) / 255
    m = x.mean(1, keepdims=True)
    x = 0.5 + (m + (x - m) * sat - 0.5) * con
    return (np.clip(x, 0, 1) * 255 + 0.5).astype(np.uint8)


def snap(rgb, pal):
    """Nearest palette colour (euclidean in sRGB) for every row of an (m, 3) array."""
    d = ((rgb[:, None, :].astype(np.int32) - pal[None].astype(np.int32)) ** 2).sum(-1)
    return pal[d.argmin(1)]


def look(img, ids, grade_=GRADE, palette=None):
    """The render with its diorama graded and the background left as rendered; snapped to `palette` if given."""
    flat = img.reshape(-1, 3).copy()
    dio = ~np.isin(ids.reshape(-1), BACKGROUND)
    flat[dio] = grade(flat[dio], *grade_)
    if palette is not None:
        flat = snap(flat, palette)
    return flat.reshape(img.shape)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("render")
    p.add_argument("--out", required=True)
    p.add_argument("--ids", required=True)
    p.add_argument("--scene")
    p.add_argument("--palette")
    p.add_argument("--scale", type=int, default=3)
    p.add_argument("--frames", type=int, default=4)
    p.add_argument("--preset", default="default")
    a = p.parse_args()
    img = np.asarray(Image.open(a.render).convert("RGB"))
    ids = np.asarray(Image.open(a.ids)).astype(np.int64)          # 16-bit: the pixel value is the object id
    if ids.shape != img.shape[:2]:
        raise SystemExit(f"{a.ids}: {ids.shape}, the render is {img.shape[:2]}")
    g = GRADE
    if a.scene:
        g = tuple(json.loads(pathlib.Path(a.scene).read_text()).get("pixel", {}).get("grade", GRADE))
    pal = None
    if a.palette:
        pal = np.unique(np.asarray(Image.open(a.palette).convert("RGB")).reshape(-1, 3), axis=0)
    px = look(img, ids, g, pal)
    big = np.repeat(np.repeat(px, a.scale, 0), a.scale, 1)
    ph = big.shape[0]
    from scene import load_preset
    from encode import CodePanel
    preset = load_preset(a.preset)
    panel = CodePanel(W, H - ph, preset["panel"], a.frames).render(0)
    out = np.concatenate([big, panel])
    assert out.shape == (H, W, 3), out.shape
    Image.fromarray(out).save(a.out)
    print(f"grade {g}, {'palette ' + str(len(pal)) if pal is not None else 'no palette'}, {a.out}")


if __name__ == "__main__":
    main()
