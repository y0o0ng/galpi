"""Render a source image as an animated ASCII short (1080x1920 mp4).

The image only supplies shape and base color per cell. Every light effect —
the build-up, the sun glow, the glittering water — is computed here over time.
"""
import argparse, pathlib, subprocess
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter

W, H, FPS = 1080, 1920, 30
CW, CH = 8, 12                       # cell size in px -> 135 x 160 cells
COLS, ROWS = W // CW, H // CH
FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"
RAMP = " .,:;-~+=*xoO#%@"            # dark -> dense
SPARK = "+*"                         # glyphs a glittering cell switches to
EDGE = "-\\|/"                       # edge running at 0, 45, 90, 135 deg (y down)
SUB = 4                              # edge analysis samples per cell side


def glyph_masks():
    font = ImageFont.truetype(FONT, 12)
    masks = []
    for ch in RAMP + SPARK + EDGE:
        im = Image.new("L", (CW, CH))
        d = ImageDraw.Draw(im)
        l, t, r, b = d.textbbox((0, 0), ch, font=font)
        d.text(((CW - (r - l)) / 2 - l, (CH - (b - t)) / 2 - t), ch, fill=255, font=font)
        masks.append(np.asarray(im, np.float32) / 255)
    return np.stack(masks)


def load_cells(path):
    """Cover-crop to 9:16; return per-cell color and a finer gray for edges."""
    im = Image.open(path).convert("RGB")
    s = max(W / im.width, H / im.height)
    im = im.resize((round(im.width * s), round(im.height * s)), Image.LANCZOS)
    l, t = (im.width - W) // 2, (im.height - H) // 2
    im = im.crop((l, t, l + W, t + H))
    rgb = np.asarray(im.resize((COLS, ROWS), Image.BOX), np.float32) / 255
    gray = np.asarray(im.convert("L").resize((COLS * SUB, ROWS * SUB), Image.BOX), np.float32) / 255
    return rgb, gray


def cell_edges(gray):
    """Per-cell edge strength, coherence and glyph index from the structure tensor."""
    g = np.pad(gray, 1, mode="edge")
    gx = (g[1:-1, 2:] - g[1:-1, :-2]) / (2 * CW / SUB)      # per real pixel: samples are not square
    gy = (g[2:, 1:-1] - g[:-2, 1:-1]) / (2 * CH / SUB)
    blk = lambda a: a.reshape(ROWS, SUB, COLS, SUB).sum((1, 3))
    jxx, jyy, jxy = blk(gx * gx), blk(gy * gy), blk(gx * gy)
    energy = jxx + jyy
    coh = np.sqrt((jxx - jyy) ** 2 + 4 * jxy ** 2) / (energy + 1e-9)
    grad = 0.5 * np.arctan2(2 * jxy, jxx - jyy)               # dominant gradient direction
    line = np.degrees(grad + np.pi / 2) % 180                   # the edge runs across it
    which = np.round(line / 45).astype(int) % 4
    return np.sqrt(energy), coh, which


def smoothstep(a, b, x):
    x = np.clip((x - a) / (b - a), 0, 1)
    return x * x * (3 - 2 * x)


class Scene:
    def __init__(self, cells, horizon=None, sun=True, seed=7):
        rgb, gray = cells
        rng = np.random.default_rng(seed)
        self.rgb = rgb
        # Saturated colors (a vermilion gate) have low luminance but should still glow,
        # so brightness mixes luminance with the max channel.
        lum = 0.5 * (rgb @ np.array([0.2126, 0.7152, 0.0722], np.float32)) + 0.5 * rgb.max(-1)
        # Only the top is normalized: stretching the bottom crushes mid-tones in bright images.
        self.lum = np.clip(lum / np.percentile(lum, 99.5), 0, 1)
        # Full-value hue of each cell; brightness comes from the light model.
        self.hue = rgb / np.maximum(rgb.max(-1, keepdims=True), 0.08)
        self.hue = self.hue ** 1.2                                 # push saturation: lights should read as neon

        # Outlines: strong, coherent edges become directional glyphs lit with the
        # color of the brighter side, so silhouettes stay readable.
        mag, coh, which = cell_edges(gray)
        self.edge = (mag > np.percentile(mag, 84)) & (coh > 0.45)
        self.edge_glyph = len(RAMP) + len(SPARK) + which
        pad = np.pad(self.lum, 1, mode="edge")
        win = np.stack([pad[dy:dy + ROWS, dx:dx + COLS] for dy in range(3) for dx in range(3)])
        k = win.argmax(0)
        dy, dx = k // 3 - 1, k % 3 - 1
        rr = np.clip(np.arange(ROWS)[:, None] + dy, 0, ROWS - 1)
        cc = np.clip(np.arange(COLS)[None, :] + dx, 0, COLS - 1)
        self.edge_lum = win.max(0)
        self.edge_hue = self.hue[rr, cc]

        rows = np.arange(ROWS, dtype=np.float32)[:, None]
        cols = np.arange(COLS, dtype=np.float32)[None, :]
        if horizon is None:  # sharpest bright->dark drop in the middle band
            m = np.convolve(self.lum.mean(1), np.ones(3) / 3, "same")
            band = slice(int(ROWS * .25), int(ROWS * .65))
            self.hrow = band.start + int(np.argmin(np.diff(m[band])))
        else:
            self.hrow = int(horizon * ROWS)
        sky = self.lum.copy(); sky[self.hrow + 2:] = 0
        self.sun = np.unravel_index(np.argmax(sky), sky.shape)

        self.water = (rows > self.hrow).astype(np.float32) * np.ones((1, COLS), np.float32)
        thr = np.percentile(self.lum[self.water > 0], 90)
        self.hl = self.water * np.clip((self.lum - thr) / (1 - thr + 1e-6), 0, 1)
        # Emitted light takes the color of the lit water (not its white peaks), saturated,
        # so a sunset glitters gold and a turquoise sea glitters cyan, never plain white.
        wl = self.lum[self.water > 0]
        lo_b, hi_b = np.percentile(wl, [50, 85])
        light = rgb[(self.water > 0) & (self.lum >= lo_b) & (self.lum <= hi_b)].mean(0)
        light = light / light.max()
        self.light = (light ** 2.5).astype(np.float32)
        self.sun_on = sun

        # 0 at the horizon, 1 at the bottom edge: drives perspective of ripples.
        self.u = np.clip((rows - self.hrow) / (ROWS - self.hrow), 0, 1) * np.ones((1, COLS))
        dist = np.abs(rows - self.hrow) / max(self.hrow, ROWS - self.hrow)
        self.t_reveal = 0.6 + 4.2 * dist ** 0.9 + rng.random((ROWS, COLS)) * 0.7
        self.t_ignite = 6.0 + 2.2 * self.u
        self.phase = rng.random((ROWS, COLS)) * 2 * np.pi
        self.freq = 0.5 + rng.random((ROWS, COLS)) * 1.1
        self.amp = 0.5 + rng.random((ROWS, COLS)) ** 2 * 1.6         # each sparkle has its own peak
        dy, dx = rows - self.sun[0], (cols - self.sun[1]) * CW / CH
        self.sun_d2 = (dx * dx + dy * dy).astype(np.float32)
        self.cols = cols
        self.rng = rng

    def frame(self, t):
        rev = smoothstep(self.t_reveal, self.t_reveal + 0.35, t)
        ign = smoothstep(self.t_ignite, self.t_ignite + 0.6, t)

        # Water: ripples travel toward the viewer, compressed near the horizon.
        ripple = 0.5 + 0.5 * np.sin(5.0 / (self.u + 0.08) - 2.4 * t + 0.08 * self.cols + self.phase * 0.4)
        spike = np.clip(np.sin(2 * np.pi * self.freq * t + self.phase + 1.5 * ripple), 0, 1) ** 8
        glit = self.hl * ign * (0.45 * ripple + 1.8 * self.amp * spike)

        base = self.lum * (1 - self.hl * (1 - ign) * 0.7)          # path stays dim until it ignites
        base = base * (1 - self.water * 0.18 * (1 - ripple))
        # Sky breathes slowly so clouds don't look frozen.
        base = base * (1 + (1 - self.water) * 0.06 * np.sin(0.6 * t + 0.07 * self.cols + self.phase * 0.2))
        sun_on = smoothstep(5.2, 6.4, t) * self.sun_on
        halo = np.exp(-self.sun_d2 / 40) * sun_on * (1.2 + 0.3 * np.sin(2 * np.pi * 0.3 * t))
        inten = base + glit + halo                                  # HDR: may exceed 1

        # Neon, not white: keep the cell's saturated hue and let brightness run past 1.
        # The tone map in compose() divides by the max channel, so overflow turns into
        # colored bloom instead of clipping to white. Only the hottest peaks get a pale core.
        lit = np.clip(glit * 0.9 + halo * 0.8, 0, 1)[..., None]
        core = np.clip(glit - 1.6, 0, 1)[..., None] * 0.35
        col = self.hue * (1 - lit) + self.light * lit
        col = col * (1 - core) + core
        disp = np.clip(inten, 0, None) ** 0.45                    # glyphs only cover part of a cell
        col = col * (0.5 + 1.6 * disp)[..., None]

        idx = np.clip(np.round(np.clip(disp, 0, 1) * (len(RAMP) - 1)), 0, len(RAMP) - 1).astype(int)
        edge = self.edge & (self.hl < 0.05) & (halo < 0.15)       # outlines are for shapes, not for the lights
        idx = np.where(edge, self.edge_glyph, idx)
        edge_col = self.edge_hue * (0.6 + 1.5 * self.edge_lum ** 0.45)[..., None]
        col = np.where(edge[..., None], np.maximum(col, edge_col), col)
        idx = np.where(glit > 1.0, len(RAMP) + 1, np.where(glit > 0.45, len(RAMP), idx))

        # Cells mid-reveal flicker through random glyphs before settling.
        decoding = (rev > 0) & (rev < 1)
        rnd = self.rng.integers(3, len(RAMP), (ROWS, COLS))
        idx = np.where(decoding, rnd, idx)
        col = col * np.where(decoding, 0.5 + rev, rev)[..., None]
        return idx, col


def compose(masks, idx, col):
    img = masks[idx][..., None] * col[:, :, None, None, :]       # R,C,CH,CW,3
    img = img.transpose(0, 2, 1, 3, 4).reshape(H, W, 3)
    # Colored bloom from the HDR image, at quarter resolution.
    small = img.reshape(H // 4, 4, W // 4, 4, 3).mean((1, 3))
    src = Image.fromarray((np.clip((small - 0.3) / 2, 0, 1) * 255).astype(np.uint8))
    for radius, weight in ((3, 2.0), (12, 2.0), (40, 1.0)):
        b = src.filter(ImageFilter.GaussianBlur(radius)).resize((W, H), Image.BILINEAR)
        img = img + weight * np.asarray(b, np.float32) / 255
    # Hue-preserving tone map: scale each pixel by its brightest channel.
    img = img / np.maximum(img.max(-1, keepdims=True), 1)
    return (img * 255).astype(np.uint8)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("image")
    p.add_argument("--out", default="out/draft.mp4")
    p.add_argument("--seconds", type=float, default=15)
    p.add_argument("--horizon", type=float, help="horizon as a fraction of height (auto if omitted)")
    p.add_argument("--no-sun", action="store_true", help="the image has no visible sun to glow")
    p.add_argument("--stills", help="comma-separated seconds to save as PNG instead of a video")
    a = p.parse_args()

    scene = Scene(load_cells(a.image), a.horizon, sun=not a.no_sun)
    masks = glyph_masks()
    out = pathlib.Path(a.out); out.parent.mkdir(parents=True, exist_ok=True)
    print(f"horizon row {scene.hrow}/{ROWS}, sun cell {scene.sun}, light {scene.light.round(2)}")

    if a.stills:
        for s in a.stills.split(","):
            Image.fromarray(compose(masks, *scene.frame(float(s)))).save(out.with_name(f"{out.stem}-{s}s.png"))
        return

    ff = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24",
                           "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-", "-c:v", "libx264",
                           "-pix_fmt", "yuv420p", "-crf", "18", "-preset", "medium", str(out)],
                          stdin=subprocess.PIPE)
    for i in range(int(a.seconds * FPS)):
        ff.stdin.write(compose(masks, *scene.frame(i / FPS)).tobytes())
    ff.stdin.close(); ff.wait()
    print(out)


if __name__ == "__main__":
    main()
