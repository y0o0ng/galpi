"""③ for a clip scene: the motion comes from a generated video, and the video already carries
the scene's direction (the prompt asks for it), so this only loops the clip to the short's
length and hands its frames to the ASCII renderer.

A clip scene is scenes/<name>.json with {"clip": "<file in work/<name>/>"}. The loop period
divides the short's length and fits in the clip; over the last `fade` seconds of each period
the clip crossfades into its own start, so the end flows into the beginning. A clip at least as
long as the short plays straight through, with no loop.
"""
import json, pathlib, subprocess
import numpy as np
from analyze import PW, PH
from animate import bilinear
from scene import ROOT


def load_clip(path):
    """Video -> uint8 frames cropped to the picture's 3:4, at the video's own resolution. Kept as
    uint8 (the video's own precision): every render worker loads its own copy."""
    st = json.loads(subprocess.check_output(["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries",
                                             "stream=width,height,r_frame_rate", "-of", "json", str(path)]))["streams"][0]
    w, h = st["width"], st["height"]
    n, d = map(int, st["r_frame_rate"].split("/"))
    cw, ch = (h * PW // PH, h) if w * PH > h * PW else (w, w * PH // PW)
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-vf", f"crop={cw}:{ch}", "-f", "rawvideo",
                          "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, ch, cw, 3), n / d


def clip_loop(length, T, min_fade):
    """Loop period that divides T and leaves at least min_fade seconds for the crossfade.
    Returns (period, fade)."""
    k = int(np.ceil(T / (length - min_fade)))
    return T / k, length - T / k


class Clip:
    def __init__(self, scene_path, preset):
        scene_path = pathlib.Path(scene_path)
        spec = json.loads(scene_path.read_text())
        self.preset = preset
        cfg = preset["clip"]
        self.layers_used = [cfg["layer"]]
        self.frames, self.fps = load_clip(ROOT / "work" / scene_path.stem / spec["clip"])
        length = len(self.frames) / self.fps
        if length >= preset["seconds"]:
            self.period, self.fade = None, 0.0
            print(f"clip {len(self.frames)} frames at {self.fps:g} fps, {length:.2f}s: plays straight, no loop")
        else:
            self.period, self.fade = clip_loop(length, preset["seconds"], cfg["min_fade"])
            print(f"clip {len(self.frames)} frames at {self.fps:g} fps, loop period {self.period:.2f}s, crossfade {self.fade:.2f}s")
        py, px = np.mgrid[0:PH, 0:PW].astype(np.float32) + 0.5
        s = self.frames.shape[2] / PW
        self.sy, self.sx = py * s - 0.5, px * s - 0.5

    def at(self, sec):
        """The clip at its own time sec, blending linearly between source frames."""
        f = sec * self.fps
        i = min(int(f), len(self.frames) - 2); w = f - i
        a, b = (self.frames[j].astype(np.float32) / 255 for j in (i, i + 1))
        return bilinear(a, self.sy, self.sx) * (1 - w) + bilinear(b, self.sy, self.sx) * w

    def frame(self, t):
        if self.period is None:
            rgb = self.at(t)
        else:
            rgb = self._looped(t)
        z = np.zeros((PH, PW), np.float32)
        return dict(rgb=rgb.astype(np.float32), spark=z, layer=np.full((PH, PW), self.layers_used[0], np.int8),
                    vis=np.ones((PH, PW), np.float32), decode=np.zeros((PH, PW), bool),
                    rim=np.zeros((PH, PW, 3), np.float32), edge_dir=np.full((PH, PW), -1, np.int8))

    def _looped(self, t):
        u = t % self.period
        rgb = self.at(u + self.fade)
        if u >= self.period - self.fade:
            w = (u - (self.period - self.fade)) / self.fade
            w = w * w * (3 - 2 * w)
            rgb = rgb * (1 - w) + self.at(u + self.fade - self.period) * w
        return rgb

    def rest(self):
        """The exposure reference: the per-pixel median of frames spread over the short. The first
        frame alone fails a clip that starts from the dark: everything after is overexposed."""
        n = 25
        span = self.preset["seconds"] if self.period is None else self.period
        return np.median([self.frame(span * k / n)["rgb"] for k in range(n)], axis=0).astype(np.float32)
