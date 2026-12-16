"""Pixel-art output of a Blender render: the diorama graded apart from its background, scaled up with nearest
neighbour, the code panel (encode.CodePanel, the preset's panel config) under it.

python pixel.py <render.png> --out <png> --ids <I.png> [--scene <json>] [--palette <png>] [--scale 3] [--frames 4]
python pixel.py --seq <frames dir> --ids-dir <passes dir> --out <mp4> [--scene <json>] [--palette <png>] [--fps 24] [--audio <wav>]

The video mode takes a folder of Blender frames (0001.png ...) and their object-index passes (I0001.png ...), grades each frame
with look() as above, puts them at an integer scale of the 1080 px width (1 for a 1080x1440 voxel render, the S2 output) and the code panel
under them (CodePanel(...).render(i) over the loop, as make.py does), and writes an mp4 through encode.writer. If the scene file has a
"panel" section the panel shows the scene's own code with the live line instead (encode.SceneCodePanel); --audio muxes a wav (AAC) into the mp4.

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


def video(a):
    import subprocess, sys
    from scene import load_preset
    from encode import CodePanel, writer
    seq, ids_dir = pathlib.Path(a.seq), pathlib.Path(a.ids_dir)
    files = sorted(seq.glob("[0-9][0-9][0-9][0-9].png"))
    if not files:
        raise SystemExit(f"no frames in {seq}")
    n = len(files)
    g, spec = GRADE, {}
    if a.scene:
        spec = json.loads(pathlib.Path(a.scene).read_text())
        g = tuple(spec.get("pixel", {}).get("grade", GRADE))
    pal = None
    if a.palette:
        pal = np.unique(np.asarray(Image.open(a.palette).convert("RGB")).reshape(-1, 3), axis=0)
    preset = load_preset(a.preset)
    first = np.asarray(Image.open(files[0]).convert("RGB"))
    scale = W // first.shape[1]
    ph = first.shape[0] * scale
    if "panel" in spec:
        from encode import SceneCodePanel
        panel = SceneCodePanel(W, H - ph, spec["panel"], n)
    else:
        panel = CodePanel(W, H - ph, preset["panel"], n)
    out = pathlib.Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    silent = out.with_name(out.stem + "-silent.mp4") if a.audio else out
    ff = writer(silent, W, H, a.fps)
    for i, fn in enumerate(files):
        img = np.asarray(Image.open(fn).convert("RGB"))
        ids = np.asarray(Image.open(ids_dir / f"I{fn.stem}.png")).astype(np.int64)
        if ids.shape != img.shape[:2]:
            raise SystemExit(f"{ids_dir}: {ids.shape} vs {img.shape[:2]}")
        px = look(img, ids, g, pal)
        if scale > 1:
            px = np.repeat(np.repeat(px, scale, 0), scale, 1)
        ff.stdin.write(np.concatenate([px, panel.render(i)]).tobytes())
        if i % 100 == 0:
            print(f"frame {i}/{n}", flush=True)
    ff.stdin.close()
    if ff.wait():
        sys.exit(f"ffmpeg failed (exit {ff.returncode}): {out}")
    if a.audio:
        r = subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(silent), "-i", a.audio, "-map", "0:v", "-map", "1:a", "-c:v", "copy",
                            "-c:a", "aac", "-b:a", "160k", "-ac", "2", "-ar", "48000", "-shortest", "-movflags", "+faststart", str(out)])
        if r.returncode:
            sys.exit(f"ffmpeg mux failed (exit {r.returncode}): {out}")
        silent.unlink()
    print(f"{n} frames, grade {g}, {'palette ' + str(len(pal)) if pal is not None else 'no palette'}, {out}")


def main():
    p = argparse.ArgumentParser()
    p.add_argument("render", nargs="?")
    p.add_argument("--out", required=True)
    p.add_argument("--ids")
    p.add_argument("--seq")
    p.add_argument("--ids-dir")
    p.add_argument("--fps", type=int, default=24)
    p.add_argument("--scene")
    p.add_argument("--palette")
    p.add_argument("--audio")
    p.add_argument("--scale", type=int, default=3)
    p.add_argument("--frames", type=int, default=4)
    p.add_argument("--preset", default="default")
    a = p.parse_args()
    if a.seq:
        if not a.ids_dir:
            raise SystemExit("--seq needs --ids-dir")
        return video(a)
    if not a.render or not a.ids:
        raise SystemExit("a still needs <render.png> and --ids")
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
