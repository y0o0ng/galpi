"""③ for a code scene: generated still images, brought to life by effects written in code.

scenes/<name>.json:
  {"kind": "code", "light": "...",
   "images": {"<name>": {"prompt": "...", "size": "1024x1536", "transparent": true}, ...},
   "stack": ["<back>", ..., "<front>"],          full-frame layers, back to front
   "effects": [{"type": "daycycle"}, {"type": "pass", "image": "tram", "behind": "town", ...}, ...],
   "depth": {"far": 0, "near": 1, "soften": 0.6, "contrast": 0.35, "haze_max": 0.3, "air": 8},   optional
   "separation": {"gap": 0.6, "gap_px": 8},   optional
   "saturation": 1.25,   optional: colors pushed away from gray, brightness kept
   "materials": true}   optional: a style per pixel for the renderer (materials.py)

Separation, along the outlines the layers give exactly: gap darkens what lies just behind a
nearer layer's (or sprite's) edge, softly, like the line an illustrator leaves
between things. Separation is wanted at the edges; filling the near layers with a cell
background was tried and only smeared them.

Depth: glyph size changes only where the picture is really cut, along a layer's own outline:
what shows of the backdrop (sky, sea) is drawn in the far cells, the layers and sprites in the
near ones. Inside a layer, distance is continuous (a road running back to a track): a depth model
gives it per pixel, and the farther a pixel the softer, flatter and the more it takes the color
of the sky at the horizon (aerial perspective: the air between lightens distant things, it does
not darken them; at dusk they take the dusk). The model gives inverse distance (0 = infinitely
far), so haze builds with distance turned back from it: haze_max x (1 - exp(-(distance - 1) / air)),
in units of the nearest part of the layers, and never passes haze_max. A street's houses a few times farther than the road take a
little; only what is really far takes much.

The first layer of the stack is the backdrop. If it is opaque, it is a sky-and-sea plate: its
horizon (the row where brightness jumps most) splits sky from sea. If it is transparent, there
is no plate and everything behind the layers is sky, painted by the effects. Where a layer is
transparent is exact, so the masks need no segmentation model.
"""
import json, pathlib
import numpy as np
from PIL import Image
from analyze import PW, PH, cover, blur, depth_map
from effects import EFFECTS, LUM
from scene import ROOT


def gap_ring(alpha, px):
    """A soft band just outside a shape: how much of what lies behind its edge is shadowed, full
    at the edge and gone about px out. Thin things (wires) get one too, which helps them read
    against the sky. (A cell-wide hard band was tried: it reads as a cut-out outline.)"""
    return np.clip(blur(alpha, px) * 2 - alpha * 2, 0, 1).astype(np.float32)


class Frame:
    """What the effects share while one frame is being made."""

    def __init__(self, scene, t):
        self.t, self.T = t, scene.T
        self.x, self.y = scene.px, scene.py
        self.sky = scene.sky_mask
        self.rgb = scene.backdrop.copy()
        self.form = scene.backdrop.copy()            # the same picture without added light: what shapes the glyphs
        self.spark = np.zeros((PH, PW), np.float32)
        self.glint = np.zeros((PH, PW), np.float32)
        self.dusk = 0.0
        self.sea_lum = None                          # the moving sea's brightness, if Ripple ran
        self.mul = np.ones(3, np.float32)            # how the layers above the backdrop are lit
        self.add = np.zeros(3, np.float32)           # light their bright parts (snow) catch
        self.solid = scene.cover.copy()              # where a layer or a sprite covers the backdrop
        self.haze = None                             # the sky's color at the horizon, this frame
        self.style = None                            # what each pixel is made of (materials.py), if known


class CodeScene:
    def __init__(self, scene_path, preset):
        scene_path = pathlib.Path(scene_path)
        self.spec = json.loads(scene_path.read_text())
        self.name = scene_path.stem
        self.preset = preset
        self.T = preset["seconds"]
        self.depth_cfg = self.spec.get("depth")
        self.layers_used = ([self.depth_cfg["far"], self.depth_cfg["near"]] if self.depth_cfg
                            else [preset["clip"]["layer"]])
        work = ROOT / "work" / scene_path.stem
        self.images = {k: Image.open(work / f"{k}.png").convert("RGBA") for k in self.spec["images"]}
        self.layer_rgb, self.layer_alpha = {}, {}
        for k in self.spec["stack"]:
            a = np.asarray(cover(self.images[k], PW, PH), np.float32) / 255
            self.layer_rgb[k], self.layer_alpha[k] = a[..., :3], a[..., 3]
        back = self.spec["stack"][0]
        opaque = self.layer_alpha[back].mean() > 0.99
        self.above = self.spec["stack"][1:] if opaque else self.spec["stack"]
        self.backdrop = self.layer_rgb[back] if opaque else np.zeros((PH, PW, 3), np.float32)
        if opaque:
            rows = self.backdrop.mean((1, 2))
            self.horizon = int(np.argmax(np.abs(np.diff(rows[200:PH - 200]))) + 200)
            # the plate is drawn separately from the layers, so its horizon can fall behind them:
            # lift the plate until a band of sea shows above the layers in the middle of the frame
            gap = min(self.ground(k) for k in self.above)
            lift = self.horizon - (gap - int(self.spec.get("sea_band", 0.12) * PH))
            if lift > 0:
                self.backdrop = np.concatenate([self.backdrop[lift:], np.repeat(self.backdrop[-1:], lift, 0)])
                self.horizon -= lift
        else:
            self.horizon = PH
        self.sky_mask = np.broadcast_to((np.arange(PH) < self.horizon)[:, None, None], (PH, PW, 1)).astype(np.float32)
        self.cover = np.zeros((PH, PW), np.float32)
        for k in self.above:
            self.cover = np.maximum(self.cover, self.layer_alpha[k])
        # bright parts of a layer (snow, white walls) catch colored light from the sky
        self.catch = {k: np.clip((self.layer_rgb[k] @ LUM - 0.45) / 0.5, 0, 1)[..., None] for k in self.above}
        if self.depth_cfg:
            self.recede(work)
        self.layer_style = {}
        if self.spec.get("materials"):
            from materials import style_map, STYLES
            mat = style_map(work)
            sky_sea = (mat == STYLES.index("sky")) | (mat == STYLES.index("sea"))
            # a layer's own pixels are never sky or sea: the map's rare slips there count as objects
            for k in self.above:
                self.layer_style[k] = np.where(sky_sea, STYLES.index("object"), mat).astype(np.uint8)
            self.backdrop_style = np.where(self.sky_mask[..., 0] > 0.5, STYLES.index("sky"), STYLES.index("sea")).astype(np.uint8)
        self.sep = self.spec.get("separation", {})
        self.gaps = {k: gap_ring(self.layer_alpha[k], self.sep.get("gap_px", 8)) * self.sep["gap"]
                     for k in self.above} if self.sep.get("gap") else {}
        py, px = np.mgrid[0:PH, 0:PW].astype(np.float32)
        self.py, self.px = py, px
        self.effects = [EFFECTS[e["type"]](self, e) for e in self.spec["effects"]]
        print(f"code scene: layers {self.spec['stack']}, horizon {self.horizon}, effects {[e['type'] for e in self.spec['effects']]}")

    def recede(self, work):
        """Run the depth model once on the still scene (cached). The layers are still, so softening
        and flattening by distance is done once here; the haze takes the sky's color, which changes
        per frame, so it is mixed in frame()."""
        cache = work / "depth.npy"
        if cache.exists():
            d = np.load(cache)
        else:
            still = self.backdrop.copy()
            for k in self.above:
                a = self.layer_alpha[k][..., None]
                still = still * (1 - a) + self.layer_rgb[k] * a
            d = depth_map(Image.fromarray((np.clip(still, 0, 1) * 255).astype(np.uint8)))
            np.save(cache, d)
        lo, hi = np.percentile(d[self.cover > 0.5], [5, 95])
        self.far = np.clip((hi - d) / max(hi - lo, 1e-6), 0, 1).astype(np.float32)   # order only: 0 near .. 1 far
        c = self.depth_cfg
        dist = hi / np.maximum(d, 1e-3)                                    # 1 at the near layers, grows to the horizon
        cap = c.get("haze_max", 0.3)
        self.haze_field = np.clip(cap * (1 - np.exp(-np.maximum(dist - 1, 0) / c.get("air", 8))), 0, cap).astype(np.float32)
        self.haze_w = self.haze_field[..., None]
        w = self.far[..., None]
        for k in self.above:
            rgb = self.layer_rgb[k]
            soft = np.stack([blur(rgb[..., i], 3) for i in range(3)], -1)
            rgb = rgb + (soft - rgb) * w * c.get("soften", 0.6)
            mean = np.stack([blur(rgb[..., i], 24) for i in range(3)], -1)
            self.layer_rgb[k] = (mean + (rgb - mean) * (1 - c.get("contrast", 0.35) * w)).astype(np.float32)

    def haze_at(self, row):
        """How much haze a sprite running along this row takes (the layers' there, in the middle)."""
        if not self.depth_cfg:
            return 0.0
        m = slice(PW // 4, 3 * PW // 4)
        return float(np.median(self.haze_field[row, m][self.cover[row, m] > 0.5]))

    def ground(self, k):
        """The row in the middle of the frame below which layer k stays solid (a track, a ridge):
        wires and branches crossing the sky above it do not count."""
        open_ = np.nonzero(self.layer_alpha[k][:, PW // 2 - 40:PW // 2 + 40].mean(1) < 0.5)[0]
        return int(open_.max()) + 1 if len(open_) else 0

    def frame(self, t):
        f = Frame(self, t)
        if self.layer_style:
            f.style = self.backdrop_style.copy()
        for e in self.effects:
            if e.stage == "backdrop":
                e.apply(f)
        if self.depth_cfg:
            band = f.rgb[max(self.horizon - 80, 0):max(self.horizon - 10, 1)]
            f.haze = band.reshape(-1, 3).mean(0) if band.size else f.rgb.reshape(-1, 3).mean(0)
        for k in self.above:
            for e in self.effects:
                if e.stage == "sprite" and e.cfg.get("behind") == k:
                    e.apply(f)
            if k in self.gaps:
                f.rgb = f.rgb * (1 - self.gaps[k][..., None])
            a = self.layer_alpha[k][..., None]
            if f.style is not None:
                f.style = np.where(a[..., 0] > 0.5, self.layer_style[k], f.style)
            lit = self.layer_rgb[k] * f.mul + self.catch[k] * f.add
            if f.haze is not None:
                lit = lit + (f.haze - lit) * self.haze_w
            f.rgb = f.rgb * (1 - a) + lit * a
            f.form = f.form * (1 - a) + self.layer_rgb[k] * a
            f.spark = f.spark * (1 - a[..., 0])
        for e in self.effects:
            if e.stage == "over":
                e.apply(f)
        sat = self.spec.get("saturation", 1.0)
        if sat != 1.0:
            # generated pictures come out pastel, and the bright glyphs bleach further
            g = (f.rgb @ LUM)[..., None]
            f.rgb = np.maximum(g + (f.rgb - g) * sat, 0)
        if self.depth_cfg:
            layer = np.where(f.solid > 0.5, self.depth_cfg["near"], self.depth_cfg["far"]).astype(np.int8)
        else:
            layer = np.full((PH, PW), self.layers_used[0], np.int8)
        extra = {"style": f.style} if f.style is not None else {}
        return dict(**extra, rgb=f.rgb.astype(np.float32), form=f.form.astype(np.float32), spark=f.spark, layer=layer,
                    vis=np.ones((PH, PW), np.float32), decode=np.zeros((PH, PW), bool),
                    rim=np.zeros((PH, PW, 3), np.float32), edge_dir=np.full((PH, PW), -1, np.int8))

    def rest(self):
        """The still the renderer takes its exposure from: the picture as generated, without the
        haze (haze lifts far darks, which would raise the black point and blank a dark dusk sky)."""
        w, self.haze_w = getattr(self, "haze_w", None), 0.0
        try:
            return np.clip(self.frame(0.0)["rgb"], 0, 1)
        finally:
            self.haze_w = w
