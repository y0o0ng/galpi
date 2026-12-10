"""Scene spec -> 30 s looping ASCII short.  python make.py scenes/<name>.json [--stills 1,5,12]

Runs ① source and ② analyze only when their outputs are missing, then renders.
"""
import argparse, multiprocessing as mp, pathlib, subprocess, sys
import numpy as np
from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parent
W, H = 1080, 1920
_S = _panel = None


def init(scene_path, preset_name, frames):
    global _S, _panel
    from scene import Scene, load_preset
    from encode import CodePanel
    from analyze import PW, PH
    preset = load_preset(preset_name)
    _S = Scene(scene_path, preset)
    _panel = CodePanel(W, H - PH, preset["panel"], frames)


def frame(i):
    from analyze import PW, PH
    from shade import shade_background, shade_hero
    from raster import draw, expand, stack
    from post import finish
    from timeline import camera, hero_pose
    S, P = _S, _S.preset
    t = i / P["fps"]
    z, drift = camera(t, S.T, P["camera"])
    pose = hero_pose(t, S.T, S.spec["hero"]["motion"])
    size = (PW, PH)
    parts = []
    for k in S.layers_used:
        layer = P["layers"][k]
        idx, col, bg, claim = shade_background(S, layer, k, t, z, drift, pose, size)
        parts.append((draw(layer, idx, col, bg, size), expand(layer, claim, size)))
    hl = P["layers"][S.hero_layer]
    idx, col, bg, claim = shade_hero(S, hl, t, z, drift, pose, size)
    parts.append((draw(hl, idx, col, bg, size), expand(hl, claim, size)))
    out = np.empty((H, W, 3), np.uint8)
    out[:PH] = finish(stack(parts), P["glow"])
    out[PH:] = _panel.render(i)
    return out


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
    if not (work / "background.png").exists() or not (work / "hero.png").exists():
        subprocess.run([py, str(ROOT / "source.py"), a.scene], check=True)
    if not (work / "labels.npz").exists():
        subprocess.run([py, str(ROOT / "analyze.py"), a.scene], check=True)
    from scene import load_preset
    preset = load_preset(a.preset)
    frames = int(preset["seconds"] * preset["fps"])
    out = pathlib.Path(a.out) if a.out else ROOT / "out" / f"{name}.mp4"
    out.parent.mkdir(parents=True, exist_ok=True)

    if a.stills:
        init(a.scene, a.preset, frames)
        for s in a.stills.split(","):
            Image.fromarray(frame(int(float(s) * preset["fps"]))).save(out.with_name(f"{out.stem}-{s}s.png"))
        return
    ff = __import__("encode").writer(out, W, H, preset["fps"])
    with mp.get_context("fork").Pool(max(mp.cpu_count() - 2, 1), init, (a.scene, a.preset, frames)) as pool:
        for n, img in enumerate(pool.imap(frame, range(frames), chunksize=2)):
            ff.stdin.write(img.tobytes())
            if n % 150 == 0:
                print(f"frame {n}/{frames}", flush=True)
    ff.stdin.close(); ff.wait()
    print(out)


if __name__ == "__main__":
    main()
