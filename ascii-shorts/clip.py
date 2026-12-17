"""③ for a clip scene: the motion comes from a generated video, and the video already carries
the scene's direction (the prompt asks for it), so this only loops the clip to the short's
length and hands its frames to the ASCII renderer.

A clip scene is scenes/<name>.json with {"clip": "<file in work/<name>/>"}. The loop period
divides the short's length and fits in the clip; over the last `fade` seconds of each period
the clip crossfades into its own start, so the end flows into the beginning. A clip at least as
long as the short plays straight through, with no loop. A clip that already ends where it begins
({"seamless": true}) plays once at its own length: the platform's repeat is the loop.

With "hdr": {"knee": k, "gain": g}, the clip also has work/<name>/hdr/L*.png, one per frame: the
render's scene-linear luminance (blender/lotus.py --hdr). The display video clips light past
white; what the luminance holds above knee, times gain, in the display's own hue, goes to the
renderer as `over`: glow only, so the glyphs stay those of the display video.

With look.normals, the clip also has work/<name>/passes/N*.png and camera.json (blender/lotus.py
--passes): each frame's surface normal, which reaches the renderer in view space as `normal`
(x right, y up, z toward the camera; zero where there is no surface). With look.objects, a map
from the object ids of passes/I*.png to materials (materials.STYLES), the clip also hands over
`style`: what each pixel is made of, so a material can draw from its own glyphs (look.styles).
"""
import json, pathlib, subprocess
import numpy as np
from analyze import PW, PH
from animate import bilinear
from scene import ROOT

HDR_SCALE = 8.0                         # blender/lotus.py writes linear luminance / HDR_SCALE


def load_clip(path):
    """Video -> uint8 frames cropped to the picture's 3:4, at the video's own resolution (the video's own
    precision). Decoded once into a .npy next to the video and memory-mapped, like the passes: every render
    worker shares the same pages (a 1080x1440 clip of 720 frames is 3.4 GB; one copy per worker ran out of RAM)."""
    st = json.loads(subprocess.check_output(["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries",
                                             "stream=width,height,r_frame_rate", "-of", "json", str(path)]))["streams"][0]
    w, h = st["width"], st["height"]
    n, d = map(int, st["r_frame_rate"].split("/"))
    cw, ch = (h * PW // PH, h) if w * PH > h * PW else (w, w * PH // PW)
    cache = path.with_name(f"{path.stem}-rgb.npy")
    if not cache.exists() or cache.stat().st_mtime < path.stat().st_mtime:
        size = ch * cw * 3
        p = subprocess.Popen(["ffmpeg", "-v", "error", "-i", str(path), "-vf", f"crop={cw}:{ch}", "-f", "rawvideo",
                              "-pix_fmt", "rgb24", "-"], stdout=subprocess.PIPE)
        count = 0
        tmp = cache.with_suffix(".part")
        with open(tmp, "wb") as f:
            while len(buf := p.stdout.read(size)) == size:
                f.write(buf)
                count += 1
        if p.wait():
            raise subprocess.CalledProcessError(p.returncode, "ffmpeg")
        raw = np.memmap(tmp, np.uint8, "r", shape=(count, ch, cw, 3))
        a = np.lib.format.open_memmap(cache, "w+", np.uint8, raw.shape)
        for k in range(0, len(raw), 32):
            a[k:k + 32] = raw[k:k + 32]
        a.flush(); del a, raw
        tmp.unlink()
    return np.load(cache, mmap_mode="r"), n / d


def load_pngs(folder, prefix, shape, dtype, depth=()):
    """One PNG per clip frame (<prefix>*.png) as one array (frames, h, w, *depth), cached next to
    them as .npy and memory-mapped: every render worker shares the same pages."""
    files = sorted(folder.glob(f"{prefix}*.png"))
    if len(files) != shape[0]:
        raise SystemExit(f"{folder}: {len(files)} {prefix} frames for a clip of {shape[0]}")
    cache = folder.parent / f"{folder.name}-{prefix}.npy"
    if not cache.exists() or cache.stat().st_mtime < max(p.stat().st_mtime for p in files):
        from PIL import Image
        a = np.lib.format.open_memmap(cache, "w+", dtype, (len(files), *shape[1:3], *depth))
        for k, p in enumerate(files):
            im = np.asarray(Image.open(p).convert("RGB") if depth else Image.open(p))
            if im.shape[:2] != shape[1:3]:
                raise SystemExit(f"{p}: {im.shape[:2]}, the clip is {shape[1:3]}")
            a[k] = im
        a.flush(); del a
    return np.load(cache, mmap_mode="r")


def view_normal(png, cam):
    """A normal pass frame (world n * 0.5 + 0.5, stored sRGB-encoded by Blender's 8-bit PNG
    writer) -> view-space normal; the background (stored 0) stays zero."""
    c = png.astype(np.float32) / 255
    n = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4) * 2 - 1
    return (n @ cam) * (png.astype(np.int32).sum(-1, keepdims=True) > 0)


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
        self.hdr = spec.get("hdr")
        if self.hdr:
            self.lum = load_pngs(ROOT / "work" / scene_path.stem / "hdr", "L", self.frames.shape, np.uint16)
        self.normals = None
        if preset["look"].get("normals"):
            passes = ROOT / "work" / scene_path.stem / "passes"
            self.normals = load_pngs(passes, "N", self.frames.shape, np.uint8, (3,))
            # camera to world; row vectors n @ rot are the normal in the camera's frame
            self.cam = np.array(json.loads((passes / "camera.json").read_text())["rotation"], np.float32)
        self.ids = None
        objects = preset["look"].get("objects")
        if objects:
            from materials import STYLES
            self.ids = load_pngs(ROOT / "work" / scene_path.stem / "passes", "I", self.frames.shape, np.uint16)
            self.lut = np.zeros(65536, np.int8)
            for k, name in objects.items():
                self.lut[int(k)] = STYLES.index(name)
        length = self.length = len(self.frames) / self.fps
        self.seamless = bool(spec.get("seamless"))
        if self.seamless:
            self.period, self.fade = None, 0.0
            print(f"clip {len(self.frames)} frames at {self.fps:g} fps, {length:.2f}s: seamless, plays once at its length")
        elif length >= preset["seconds"]:
            self.period, self.fade = None, 0.0
            print(f"clip {len(self.frames)} frames at {self.fps:g} fps, {length:.2f}s: plays straight, no loop")
        else:
            self.period, self.fade = clip_loop(length, preset["seconds"], cfg["min_fade"])
            print(f"clip {len(self.frames)} frames at {self.fps:g} fps, loop period {self.period:.2f}s, crossfade {self.fade:.2f}s")
        py, px = np.mgrid[0:PH, 0:PW].astype(np.float32) + 0.5
        s = self.frames.shape[2] / PW
        self.sy, self.sx = py * s - 0.5, px * s - 0.5
        self.iy = np.clip(np.round(self.sy), 0, self.frames.shape[1] - 1).astype(int)   # nearest source pixel
        self.ix = np.clip(np.round(self.sx), 0, self.frames.shape[2] - 1).astype(int)

    def at(self, sec):
        """The clip at its own time sec, blending linearly between source frames: the display
        rgb, and the linear luminance (None without hdr)."""
        f = sec * self.fps
        i = min(int(f), len(self.frames) - 2); w = f - i
        a, b = (self.frames[j].astype(np.float32) / 255 for j in (i, i + 1))
        rgb = bilinear(a, self.sy, self.sx) * (1 - w) + bilinear(b, self.sy, self.sx) * w
        if self.normals is not None:
            a, b = (view_normal(self.normals[j], self.cam) for j in (i, i + 1))
            self._normal = bilinear(a, self.sy, self.sx) * (1 - w) + bilinear(b, self.sy, self.sx) * w
        if self.ids is not None:              # ids do not blend: the nearer frame's
            self._style = self.lut[self.ids[i + (w >= 0.5)][self.iy, self.ix]]
        if not self.hdr:
            return rgb, None
        a, b = (self.lum[j].astype(np.float32) * (HDR_SCALE / 65535) for j in (i, i + 1))
        return rgb, bilinear(a, self.sy, self.sx) * (1 - w) + bilinear(b, self.sy, self.sx) * w

    def frame(self, t):
        rgb, lum = self.at(t) if self.period is None else self._looped(t)
        z = np.zeros((PH, PW), np.float32)
        extra = {}
        if lum is not None:
            hue = rgb / np.maximum(rgb.max(-1, keepdims=True), 1e-3)
            past = np.maximum(lum - self.hdr["knee"], 0) * self.hdr["gain"]
            extra["over"] = (past[..., None] * hue).astype(np.float32)
        if self.normals is not None:          # in a looped clip's crossfade: the normal of the frame faded into
            extra["normal"] = self._normal.astype(np.float32)
        if self.ids is not None:
            extra["style"] = self._style
        return dict(rgb=rgb.astype(np.float32), spark=z, layer=np.full((PH, PW), self.layers_used[0], np.int8),
                    vis=np.ones((PH, PW), np.float32), decode=np.zeros((PH, PW), bool),
                    rim=np.zeros((PH, PW, 3), np.float32), edge_dir=np.full((PH, PW), -1, np.int8), **extra)

    def _looped(self, t):
        u = t % self.period
        rgb, lum = self.at(u + self.fade)
        if u >= self.period - self.fade:
            w = (u - (self.period - self.fade)) / self.fade
            w = w * w * (3 - 2 * w)
            rgb2, lum2 = self.at(u + self.fade - self.period)
            rgb = rgb * (1 - w) + rgb2 * w
            if lum is not None:
                lum = lum * (1 - w) + lum2 * w
        return rgb, lum

    def rest(self):
        """The exposure reference: the per-pixel median of frames spread over the short. The first
        frame alone fails a clip that starts from the dark: everything after is overexposed."""
        n = 25
        span = min(self.preset["seconds"], self.length) if self.period is None else self.period
        return np.median([self.frame(span * k / n)["rgb"] for k in range(n)], axis=0).astype(np.float32)
