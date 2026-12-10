"""③ Scene: place the hero, derive the per-cell fields the shader reads, list the lights.

Background fields live on the analysis grid (240 x 270 cells of 4x6 px over the
1080x1440 picture). Hero fields live on the hero's own pixel grid; the shader maps
screen cells into it through the hero's placement and pose.
"""
import json, pathlib
import numpy as np
from analyze import PW, PH, CW as LW, CH as LH, COLS as LC, ROWS as LR, blur
from timeline import cell_times

ROOT = pathlib.Path(__file__).resolve().parent
DEPTH_INDEX = {"far": 0, "mid": 1, "near": 2}


def load_preset(name="default"):
    return json.loads((ROOT / "presets" / f"{name}.json").read_text())


def neighbor_brightest(bright, color):
    """Color and brightness of the brightest of the 3x3 neighbors: an outline is lit by its bright side."""
    pad_b = np.pad(bright, 1, mode="edge")
    win = np.stack([pad_b[dy:dy + bright.shape[0], dx:dx + bright.shape[1]] for dy in range(3) for dx in range(3)])
    k = win.argmax(0)
    rr = np.clip(np.arange(bright.shape[0])[:, None] + k // 3 - 1, 0, bright.shape[0] - 1)
    cc = np.clip(np.arange(bright.shape[1])[None, :] + k % 3 - 1, 0, bright.shape[1] - 1)
    return color[rr, cc], win.max(0)


def hues(color):
    h = color / np.maximum(color.max(-1, keepdims=True), 0.06)
    return (h ** 1.25).astype(np.float32), (h ** 2.2).astype(np.float32)   # body color, neon light color


def levels(bright, highlight, inside):
    """Quartile brightness levels within `inside`, level 4 where the highlight score stands out."""
    q = np.percentile(bright[inside], [25, 50, 75])
    lvl = np.digitize(bright, q).astype(np.int8)
    lvl[(highlight > np.percentile(highlight[inside], 97.5)) & inside & (bright > q[1])] = 4
    return lvl


class Scene:
    def __init__(self, scene_path, preset):
        scene_path = pathlib.Path(scene_path)
        self.spec = json.loads(scene_path.read_text())
        self.preset = preset
        self.T = preset["seconds"]
        work = ROOT / "work" / scene_path.stem
        L = np.load(work / "labels.npz")
        rng = np.random.default_rng(7)

        # ---- background, on the analysis grid
        self.color = L["color"]
        self.hue, self.neon = hues(self.color)
        self.bright = L["bright"]
        self.level = L["bright_level"]
        self.depth = L["depth"]
        self.depth_level = L["depth_level"]
        e = L["edge"]
        en = np.clip(e / np.percentile(e, 92), 0, 1)
        lc = np.abs(self.bright - blur(self.bright, 3))
        # How much is going on in a cell: flat areas get sparse glyphs, detail gets dense ones.
        self.structure = np.clip(0.65 * en + 0.35 * np.clip(lc / np.percentile(lc, 95), 0, 1), 0, 1)
        lk = preset["look"]
        # Strict edges: only long, clean boundaries become edge glyphs.
        self.edge_on = (e > np.percentile(e, lk["edge_pct"])) & (L["edge_coherence"] > lk["edge_coherence"])
        lo = np.percentile(self.bright, 1)
        self.tone = np.clip((self.bright - lo) / max(1 - lo, 1e-6), 0, 1).astype(np.float32)
        self.edge_dir = L["edge_dir"]
        self.rim_hue, self.rim_bright = neighbor_brightest(self.bright, self.hue)
        self.highlight = np.where(self.level == 4, np.clip(L["highlight"] * 1.5, 0, 1), 0).astype(np.float32)

        # ---- hero
        self._place_hero(L, preset["hero"])
        ys = (np.arange(LR) + 0.5) * LH
        xs = (np.arange(LC) + 0.5) * LW
        d = np.hypot(ys[:, None] - self.hero_center[1], xs[None, :] - self.hero_center[0])
        self.dist = (d / d.max()).astype(np.float32)
        hero_level = DEPTH_INDEX[self.spec["hero"]["depth"]]
        hero_depth = self.depth[self.depth_level == hero_level].mean() if (self.depth_level == hero_level).any() else 0.5
        p0, p1 = preset["camera"]["parallax"]
        self.hero_parallax = p0 + (p1 - p0) * hero_depth
        self._merge_layers(preset["depth"])
        hero_level = self.layer_of[hero_level]
        depth_gap = np.abs(self.depth - hero_depth)
        self.times = cell_times(self.dist, depth_gap / max(depth_gap.max(), 1e-6), rng, preset["timeline"])
        self.hero_layer = hero_level

        # ---- lights: radial coordinate inside each blob (0 center .. 1 edge), and a phase per blob
        ids = L["light_id"]
        self.light_rho = np.full(ids.shape, np.inf, np.float32)
        self.light_phase = np.zeros(ids.shape, np.float32)
        for k in range(1, int(ids.max()) + 1):
            r, c = np.nonzero(ids == k)
            cy, cx = r.mean(), c.mean()
            dd = np.hypot((r - cy) * LH, (c - cx) * LW)
            self.light_rho[r, c] = dd / max(dd.max(), 1e-6)
            self.light_phase[r, c] = rng.random() * 2 * np.pi

        # ---- per-cell randomness for twinkles (integer cycles per loop so it repeats)
        self.k = rng.integers(15, 46, (LR, LC))
        self.phase = (rng.random((LR, LC)) * 2 * np.pi).astype(np.float32)
        self.amp = (0.5 + rng.random((LR, LC)) ** 2 * 1.6).astype(np.float32)
        self.rng = rng

    def _merge_layers(self, cfg):
        """Keep a depth-layer boundary only where it sits in a valley of the depth histogram,
        i.e. on a real jump in distance. A smooth tilt (a pond seen from above) has no valley,
        and cutting it would split one surface into two looks."""
        from analyze import multi_otsu3
        t1, t2 = multi_otsu3(self.depth.ravel())
        hist = np.histogram(self.depth, bins=32, range=(0, 1))[0]
        hist = hist / hist.mean()
        real = [bool(hist[min(int(t * 32), 31)] < cfg["valley"]) for t in (t1, t2)]
        self.layer_of = {(True, True): [0, 1, 2], (False, True): [1, 1, 2],
                         (True, False): [0, 1, 1], (False, False): [1, 1, 1]}[tuple(real)]
        self.depth_level = np.array(self.layer_of, np.int8)[self.depth_level]
        self.layers_used = sorted(set(self.layer_of))
        self.base_layer = self.layers_used[0]
        self.atmo = 1.0 if any(real) else 0.0
        print(f"depth boundaries kept {real} -> layers {self.layers_used}, aerial perspective {self.atmo}")

    def _place_hero(self, L, cfg):
        a = L["hero_alpha"]
        h, w = a.shape
        self.hero_scale = min(cfg["box"][0] * PW / w, cfg["box"][1] * PH / h)
        hw, hh = w * self.hero_scale, h * self.hero_scale
        # Composition: of a few candidate spots, take the calmest stage (least detail and glitter
        # under the hero's box), with a mild pull toward the center.
        busy = self.structure + self.highlight
        best = None
        for fx, fy in [(0.5, 0.5), (0.5, 0.56), (0.44, 0.54), (0.56, 0.54), (0.5, 0.44), (0.4, 0.6), (0.6, 0.6)]:
            cx, cy = fx * PW, fy * PH
            r0, r1 = int((cy - hh / 2) / LH), int((cy + hh / 2) / LH)
            c0, c1 = int((cx - hw / 2) / LW), int((cx + hw / 2) / LW)
            box = busy[max(r0, 0):max(r1, 1), max(c0, 0):max(c1, 1)]
            score = box.mean() + 0.3 * np.hypot(fx - 0.5, fy - 0.52)
            if best is None or score < best[0]:
                best = (score, cx, cy)
        self.hero_center = np.array([best[1], best[2]], np.float32)

        alpha = L["hero_alpha"]
        inside = alpha > 0.5
        self.hero_alpha = alpha
        self.hero_bright = L["hero_bright"]
        self.hero_hue, self.hero_neon = hues(L["hero_rgb"])
        self.hero_level = levels(self.hero_bright, L["hero_highlight"], inside)
        he = L["hero_edge"]
        lk = self.preset["look"]
        self.hero_edge_on = (he > np.percentile(he[inside], lk["edge_pct"])) & (L["hero_edge_coherence"] > lk["edge_coherence"])
        self.hero_rgb = L["hero_rgb"].astype(np.float32)
        lo = np.percentile(self.hero_bright[inside], 1)
        self.hero_tone = np.clip((self.hero_bright - lo) / max(1 - lo, 1e-6), 0, 1).astype(np.float32)
        self.hero_edge_dir = L["hero_edge_dir"]
        hl = L["hero_highlight"]
        self.hero_highlight = np.where(self.hero_level == 4, np.clip(hl / max(np.percentile(hl[inside], 99.5), 1e-6), 0, 1), 0)
        # Silhouette: the outline that stays on screen between loops.
        ga = np.hypot(*np.gradient(alpha))
        # Thick enough that a screen cell sampling at its center always lands on it.
        r = max(int(np.ceil(max(max(l["cell"]) for l in self.preset["layers"]) / self.hero_scale / 2)), 1)
        self.hero_outline = (blur((ga > 0.08).astype(np.float32), r) > 0) & inside
        self.hero_shadow = np.clip(blur(alpha.astype(np.float32), max(int(cfg["shadow"]["blur"] * w), 1)), 0, 1)
        lcon = np.abs(self.hero_bright - blur(self.hero_bright, 3))
        self.hero_structure = np.clip(0.6 * np.clip(he / np.percentile(he[inside], 92), 0, 1)
                                      + 0.4 * np.clip(lcon / max(np.percentile(lcon[inside], 95), 1e-6), 0, 1), 0, 1)
        yy, xx = np.mgrid[0:h, 0:w]
        dh = np.hypot(yy - h / 2, xx - w / 2)
        self.hero_dist = (dh / dh.max()).astype(np.float32)
        self.hero_size = np.array([w, h], np.float32)
        print(f"hero placed at {self.hero_center.round()} scale {self.hero_scale:.2f}")
