"""Scene spec -> 30 s looping ASCII short.  python make.py scenes/<name>.json [--stills 1,5,12]

Runs ① source and ② analyze only when their outputs are missing, then renders:
③ animate.py makes each frame as a picture, ④ ascii.py turns it into glyphs, ⑤ glow, panel, mp4.
Glyph choice remembers the previous frame (time coherence), so it runs in frame order in this
process; the costly parts before and after it run in two worker pools.
"""
import os
for v in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ.setdefault(v, "1")        # one thread per worker: the pools already fill the cores
import argparse, multiprocessing as mp, pathlib, pickle, subprocess, sys, tempfile
import numpy as np
from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parent
W, H = 1080, 1920
_E = _R = _panel = None


def setup(scene_path, preset_name):
    """③ for the scene (the still-picture engine, or a generated clip) and ④ calibrated on it."""
    import json
    from scene import load_preset
    from ascii import Ascii
    preset = load_preset(preset_name)
    spec = json.loads(pathlib.Path(scene_path).read_text())
    preset["look"].update(spec.get("look", {}))          # a scene may adjust the look (lotus3d: no added saturation)
    if spec.get("clip"):
        from clip import Clip
        E = Clip(scene_path, preset)
    elif spec.get("kind") == "code":
        from code_scene import CodeScene
        E = CodeScene(scene_path, preset)
    else:
        from scene import Scene
        from animate import Engine
        E = Engine(Scene(scene_path, preset))
    return E, Ascii(preset, E.rest())


def init_measure(scene_path, preset_name):
    global _E, _R
    _E, _R = setup(scene_path, preset_name)


def measure(i):
    return _R.measure(_E.frame(i / _E.preset["fps"]), _E.layers_used)


def init_finish(preset_name, frames, scene_path=None):
    global _panel, _glow
    from scene import load_preset
    from encode import CodePanel, SceneCodePanel
    from analyze import PH
    preset = load_preset(preset_name)
    spec = __import__("json").loads(pathlib.Path(scene_path).read_text()) if scene_path else {}
    if "panel" in spec:
        # the scene's own code: its timeline counts the clip's frames, the video may run at another fps
        n = __import__("json").loads((ROOT / spec["panel"]["timeline"]).read_text())["frames"]
        panel = SceneCodePanel(W, H - PH, spec["panel"], n)
        _panel = type("Mapped", (), {"render": staticmethod(lambda i: panel.render(i * n // frames))})
    else:
        _panel = CodePanel(W, H - PH, preset["panel"], frames)
    _glow = preset["glow"]


def finish_frame(job):
    from analyze import PW, PH
    from ascii import compose
    from post import finish
    i, parts = job
    out = np.empty((H, W, 3), np.uint8)
    out[:PH] = finish(compose(parts, (PW, PH)), _glow)
    out[PH:] = _panel.render(i)
    return out.tobytes()


def main():
    p = argparse.ArgumentParser()
    p.add_argument("scene")
    p.add_argument("--preset", default="default")
    p.add_argument("--out")
    p.add_argument("--stills", help="comma-separated seconds to save as PNG instead of a video")
    a = p.parse_args()
    name = pathlib.Path(a.scene).stem
    work = ROOT / "work" / name
    py = sys.executable
    spec = __import__("json").loads(pathlib.Path(a.scene).read_text())
    if spec.get("kind") == "code":
        if any(not (work / f"{k}.png").exists() for k in spec["images"]) or (spec.get("night") and not (work / "night.png").exists()) \
                or (spec.get("materials") and not (work / "material.png").exists()):
            subprocess.run([py, str(ROOT / "source.py"), a.scene], check=True)
    elif not spec.get("clip"):
        if not (work / "background.png").exists() or not (work / "hero.png").exists() \
                or (spec.get("materials") and not (work / "material.png").exists()):
            subprocess.run([py, str(ROOT / "source.py"), a.scene], check=True)
        if not (work / "labels.npz").exists():
            subprocess.run([py, str(ROOT / "analyze.py"), a.scene], check=True)
    from scene import load_preset
    preset = load_preset(a.preset)
    out = pathlib.Path(a.out) if a.out else ROOT / "out" / f"{name}.mp4"
    out.parent.mkdir(parents=True, exist_ok=True)

    E, R = setup(a.scene, a.preset)
    # a seamless clip is as long as it is; everything else fills the short
    frames = round((E.length if getattr(E, "seamless", False) else preset["seconds"]) * preset["fps"])
    if a.stills:
        # A still has no previous frame to hold glyphs from; it shows the frame as it is.
        init_finish(a.preset, frames, a.scene)
        for s in a.stills.split(","):
            i = int(float(s) * preset["fps"])
            R.state = {}                                  # nor the glyphs of the still before it
            parts = R.choose(R.measure(E.frame(i / preset["fps"]), E.layers_used))
            img = np.frombuffer(finish_frame((i, parts)), np.uint8).reshape(H, W, 3)
            Image.fromarray(img).save(out.with_name(f"{out.stem}-{s}s.png"))
        return
    ff = __import__("encode").writer(out, W, H, preset["fps"])
    n = max(mp.cpu_count() - 2, 2)
    ctx = mp.get_context("fork")
    # Measurements go to a temporary file on disk, not a list: a 30 s render's measurements are
    # many GB. The measuring workers each hold the whole scene, so they close before finishing starts.
    store = tempfile.TemporaryFile(dir=out.parent)
    with ctx.Pool(n // 2, init_measure, (a.scene, a.preset)) as pa:
        for m in pa.imap(measure, range(frames), chunksize=2):
            pickle.dump(m, store, protocol=pickle.HIGHEST_PROTOCOL)
    print("measured", flush=True)

    def measured():
        store.seek(0)
        for _ in range(frames):
            yield pickle.load(store)

    # Glyph choice remembers earlier frames. One warm-up pass over the whole loop (on cached
    # measurements, it is cheap) leaves the memory where the last frame does, so frame 0
    # continues from frame N-1 and the loop seam holds the same glyphs. A clip that plays
    # straight has no seam: warming up would carry its last frame into its first. A seamless clip's
    # seam is the platform's repeat, so it warms up like a loop.
    if getattr(E, "period", 0) is not None or getattr(E, "seamless", False):
        for m in measured():
            R.choose(m)
    chosen = ((i, R.choose(m)) for i, m in enumerate(measured()))
    with ctx.Pool(n - n // 2, init_finish, (a.preset, frames, a.scene)) as pb:
        for k, img in enumerate(pb.imap(finish_frame, chosen, chunksize=2)):
            ff.stdin.write(img)
            if k % 150 == 0:
                print(f"frame {k}/{frames}", flush=True)
    store.close()
    ff.stdin.close()
    if ff.wait():
        sys.exit(f"ffmpeg failed (exit {ff.returncode}): {out}")
    print(out)


if __name__ == "__main__":
    main()
