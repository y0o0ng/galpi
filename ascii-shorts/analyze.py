"""② Analyze: label every small cell of the background, and map the hero per pixel.

Background cells (4x6 px over the 1080x1440 picture area -> 270 x 240 cells):
  color, bright (value + 5 levels), depth (value + 3 levels), highlight score,
  light-source blob id, edge strength / coherence / direction.
The hero is only mapped per pixel here; ③ places it and pools it into cells.
"""
import argparse, json, pathlib
from collections import deque
import numpy as np
from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parent
PW, PH = 1080, 1440                       # picture area (3:4), the code panel sits below it
CW, CH = 4, 6                             # analysis cell
COLS, ROWS = PW // CW, PH // CH
DEPTH_MODEL = ROOT / "models" / "depth-anything-v2-small-fp16.onnx"
BRIGHT_NAMES = ["shadow", "low", "mid", "high", "highlight"]
DEPTH_NAMES = ["far", "mid", "near"]


def cover(im, w, h):
    s = max(w / im.width, h / im.height)
    im = im.resize((round(im.width * s), round(im.height * s)), Image.LANCZOS)
    l, t = (im.width - w) // 2, (im.height - h) // 2
    return im.crop((l, t, l + w, t + h))


def brightness(rgb):
    """Luminance mixed with the max channel, so saturated colors (vermilion) still read bright."""
    return 0.5 * (rgb @ np.array([0.2126, 0.7152, 0.0722], np.float32)) + 0.5 * rgb.max(-1)


def pool(a, ch=CH, cw=CW):
    h, w = a.shape[0] // ch, a.shape[1] // cw
    return a[:h * ch, :w * cw].reshape(h, ch, w, cw, *a.shape[2:]).mean((1, 3))


def blur(a, radius):
    """Box blur of a float grid (Pillow's box blur does not take float images)."""
    k = 2 * radius + 1
    p = np.pad(a.astype(np.float64), radius, mode="edge")
    c = np.cumsum(np.cumsum(np.pad(p, ((1, 0), (1, 0))), 0), 1)
    return ((c[k:, k:] - c[:-k, k:] - c[k:, :-k] + c[:-k, :-k]) / (k * k)).astype(np.float32)


def edges(gray, ch=CH, cw=CW):
    """Structure tensor per block: strength, coherence (0 noisy .. 1 a clean line), line direction 0..3."""
    g = np.pad(gray, 1, mode="edge")
    gx = (g[1:-1, 2:] - g[1:-1, :-2]) / 2
    gy = (g[2:, 1:-1] - g[:-2, 1:-1]) / 2
    jxx, jyy, jxy = (pool(v, ch, cw) for v in (gx * gx, gy * gy, gx * gy))
    energy = jxx + jyy
    coh = np.sqrt((jxx - jyy) ** 2 + 4 * jxy ** 2) / (energy + 1e-9)
    line = np.degrees(0.5 * np.arctan2(2 * jxy, jxx - jyy) + np.pi / 2) % 180
    return np.sqrt(energy), coh, (np.round(line / 45).astype(np.int8) % 4)   # 0 -  1 \  2 |  3 /


def highlight_score(b, radius):
    """How much brighter than its surroundings: sparkles and glints, not big bright areas."""
    return np.clip(b - blur(b, radius), 0, None)


def depth_map(im):
    import onnxruntime as ort
    sess = ort.InferenceSession(str(DEPTH_MODEL), providers=["CPUExecutionProvider"])
    w = 518; h = round(w * im.height / im.width / 14) * 14
    x = np.asarray(im.resize((w, h), Image.BICUBIC), np.float32) / 255
    x = (x - [0.485, 0.456, 0.406]) / [0.229, 0.224, 0.225]
    d = sess.run(None, {"pixel_values": x.transpose(2, 0, 1)[None].astype(np.float32)})[0][0]
    d = np.asarray(Image.fromarray(d.astype(np.float32), mode="F").resize(im.size, Image.BILINEAR))
    lo, hi = np.percentile(d, [1, 99])
    return np.clip((d - lo) / max(hi - lo, 1e-6), 0, 1)          # 0 far .. 1 near (model gives relative disparity)


def multi_otsu3(v, bins=64):
    """Two thresholds that maximize between-class variance: they fall in the histogram's valleys."""
    hist, edges_ = np.histogram(v, bins=bins, range=(0, 1))
    p = hist / hist.sum(); c = (edges_[:-1] + edges_[1:]) / 2
    best, ts = -1, (1 / 3, 2 / 3)
    for i in range(1, bins - 1):
        for j in range(i + 1, bins):
            var = 0
            for s in (slice(0, i), slice(i, j), slice(j, bins)):
                w = p[s].sum()
                if w > 0:
                    var += w * ((p[s] * c[s]).sum() / w) ** 2
            if var > best:
                best, ts = var, (edges_[i], edges_[j])
    return ts


def blobs(mask, min_cells):
    """4-connected components of a boolean grid; components smaller than min_cells are dropped."""
    ids = np.zeros(mask.shape, np.int16); n = 0
    for r, c in zip(*np.nonzero(mask)):
        if ids[r, c]:
            continue
        n += 1; q = deque([(r, c)]); ids[r, c] = n; cells = [(r, c)]
        while q:
            y, x = q.popleft()
            for yy, xx in ((y + 1, x), (y - 1, x), (y, x + 1), (y, x - 1)):
                if 0 <= yy < mask.shape[0] and 0 <= xx < mask.shape[1] and mask[yy, xx] and not ids[yy, xx]:
                    ids[yy, xx] = n; q.append((yy, xx)); cells.append((yy, xx))
        if len(cells) < min_cells:
            for y, x in cells:
                ids[y, x] = -1
            n -= 1
    ids[ids < 0] = 0
    # renumber densely
    out = np.zeros_like(ids)
    for k, v in enumerate(sorted(set(np.unique(ids)) - {0}), 1):
        out[ids == v] = k
    return out


def analyze_background(im):
    rgb_px = np.asarray(im, np.float32) / 255
    b_px = brightness(rgb_px)
    b_px = np.clip(b_px / max(np.percentile(b_px, 99.5), 1e-6), 0, 1)

    color = pool(rgb_px)
    bright = pool(b_px)
    hl = pool(highlight_score(b_px, 9))                 # ~2 cells around
    hl = hl / max(np.percentile(hl, 99.9), 1e-6)

    level = np.digitize(bright, np.percentile(bright, [25, 50, 75])).astype(np.int8)
    is_hl = (hl > np.percentile(hl, 97.5)) & (bright > np.median(bright))
    level[is_hl] = 4

    depth = pool(depth_map(im))
    t1, t2 = multi_otsu3(depth)
    depth_level = np.digitize(depth, [t1, t2]).astype(np.int8)

    # Light sources: big, very bright, smooth areas (a sun, a lantern). Sparkles are highlights.
    lit = blur(bright, 2) > max(np.percentile(bright, 97), 0.85)
    light_id = blobs(lit, min_cells=40)

    mag, coh, direction = edges(b_px)
    return dict(color=color.astype(np.float32), bright=bright.astype(np.float32), bright_level=level,
                highlight=np.clip(hl, 0, 1).astype(np.float32), depth=depth.astype(np.float32),
                depth_level=depth_level, depth_thresholds=np.array([t1, t2], np.float32),
                light_id=light_id, edge=mag.astype(np.float32), edge_coherence=coh.astype(np.float32),
                edge_dir=direction)


def analyze_hero(im):
    """Per-pixel maps of the hero, cropped to its alpha box, at half resolution."""
    a = im.getchannel("A")
    im = im.crop(a.point(lambda v: 255 if v > 8 else 0).getbbox())
    im = im.resize((im.width // 2, im.height // 2), Image.LANCZOS)
    px = np.asarray(im, np.float32) / 255
    rgb, alpha = px[..., :3], px[..., 3]
    b = brightness(rgb) * (alpha > 0.5)
    b = np.clip(b / max(np.percentile(b[alpha > 0.5], 99.5), 1e-6), 0, 1)
    hl = highlight_score(b, 6) * (alpha > 0.5)
    mag, coh, direction = edges(b, 1, 1)
    # The silhouette is always an edge, whatever the inside looks like.
    amag, acoh, adir = edges(alpha, 1, 1)
    use_alpha = amag > mag
    return dict(hero_rgb=rgb.astype(np.float32), hero_alpha=alpha.astype(np.float32),
                hero_bright=b.astype(np.float32), hero_highlight=hl.astype(np.float32),
                hero_edge=np.where(use_alpha, amag, mag).astype(np.float32),
                hero_edge_coherence=np.where(use_alpha, acoh, coh).astype(np.float32),
                hero_edge_dir=np.where(use_alpha, adir, direction).astype(np.int8))


def debug_sheet(im, L, hero_im, H):
    pal_b = np.array([[14, 16, 40], [40, 70, 140], [60, 150, 150], [210, 205, 150], [255, 40, 60]], np.uint8)
    pal_d = np.array([[40, 60, 150], [60, 170, 120], [240, 190, 70]], np.uint8)
    up = lambda a: Image.fromarray(a).resize((PW, PH), Image.NEAREST)
    bl = up(pal_b[L["bright_level"]])
    dv = (L["depth"] * 255).astype(np.uint8)
    dl = np.asarray(up(pal_d[L["depth_level"]])).astype(np.float32)
    dshade = np.asarray(up(np.stack([dv] * 3, -1))).astype(np.float32)
    dimg = Image.fromarray((0.55 * dl + 0.45 * dshade).astype(np.uint8))
    # edges (coherent, strong) in white over dim image, light blobs tinted
    e = (L["edge"] > np.percentile(L["edge"], 85)) & (L["edge_coherence"] > 0.45)
    base = (np.asarray(im.resize((COLS, ROWS), Image.BOX), np.float32) * 0.3).astype(np.uint8)
    base[e] = 255
    base[L["light_id"] > 0] = [255, 170, 40]
    eimg = up(base)
    sheet = Image.new("RGB", (PW * 4, PH), (0, 0, 0))
    for i, p in enumerate((im, bl, dimg, eimg)):
        sheet.paste(p, (i * PW, 0))
    # hero strip: rgb on dark, brightness levels inside alpha, edges
    a = H["hero_alpha"] > 0.5
    hb = np.digitize(H["hero_bright"], np.percentile(H["hero_bright"][a], [25, 50, 75])).astype(np.int8)
    hhl = H["hero_highlight"] > np.percentile(H["hero_highlight"][a], 97.5)
    hb[hhl] = 4
    hbl = pal_b[hb] * a[..., None]
    he = (H["hero_edge"] > np.percentile(H["hero_edge"], 90)) & (H["hero_edge_coherence"] > 0.45)
    hel = np.where(he[..., None], 255, 0).astype(np.uint8).repeat(3, -1)
    dark = Image.new("RGBA", hero_im.size, (30, 30, 45, 255)); dark.alpha_composite(hero_im)
    strip = [dark.convert("RGB").resize(hbl.shape[1::-1]), Image.fromarray(hbl.astype(np.uint8)), Image.fromarray(hel)]
    hs = Image.new("RGB", (sum(s.width for s in strip) + 40, max(s.height for s in strip)))
    x = 0
    for s in strip:
        hs.paste(s, (x, 0)); x += s.width + 20
    return sheet, hs


def main():
    p = argparse.ArgumentParser()
    p.add_argument("scene", help="path to scenes/<name>.json")
    a = p.parse_args()
    name = pathlib.Path(a.scene).stem
    work = ROOT / "work" / name
    im = cover(Image.open(work / "background.png").convert("RGB"), PW, PH)
    L = analyze_background(im)
    hero_im = Image.open(work / "hero.png").convert("RGBA")
    H = analyze_hero(hero_im)
    np.savez_compressed(work / "labels.npz", **L, **H)
    sheet, hs = debug_sheet(im, L, hero_im.crop(hero_im.getchannel("A").point(lambda v: 255 if v > 8 else 0).getbbox())
                            .resize(H["hero_alpha"].shape[1::-1]), H)
    sheet.save(work / "labels-background.png"); hs.save(work / "labels-hero.png")
    counts = {BRIGHT_NAMES[i]: round(float((L["bright_level"] == i).mean() * 100), 1) for i in range(5)}
    dcounts = {DEPTH_NAMES[i]: round(float((L["depth_level"] == i).mean() * 100), 1) for i in range(3)}
    print(json.dumps({"bright_%": counts, "depth_%": dcounts,
                      "depth_thresholds": [round(float(t), 3) for t in L["depth_thresholds"]],
                      "light_sources": int(L["light_id"].max())}, ensure_ascii=False))


if __name__ == "__main__":
    main()
