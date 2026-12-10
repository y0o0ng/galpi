"""⑥ Raster: glyph tables per cell size, drawing glyph grids, stacking layers back to front."""
import numpy as np
from PIL import Image, ImageDraw, ImageFont

FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"
# Reference-2 glyphs topped with B and W: heavier than $ yet evenly inked (see README, ASCII 연구).
RAMP = " .:;+rcvixtJoX%$BW"
SPARK = "+*"
EDGE = "-\\|/"                       # line at 0, 45, 90, 135 degrees (y down)
DOT = "."                            # what the darkest cells show instead of a blank
GLYPHS = RAMP + SPARK + EDGE + DOT
SPARK0, EDGE0, DOT0 = len(RAMP), len(RAMP) + len(SPARK), len(RAMP) + len(SPARK) + len(EDGE)
_atlas, _ramp = {}, {}


def atlas(cell, size):
    key = (tuple(cell), size)
    if key not in _atlas:
        cw, ch = cell
        font = ImageFont.truetype(FONT, size)
        masks = []
        for g in GLYPHS:
            im = Image.new("L", (cw, ch))
            d = ImageDraw.Draw(im)
            l, t, r, b = d.textbbox((0, 0), g, font=font)
            d.text(((cw - (r - l)) / 2 - l, (ch - (b - t)) / 2 - t), g, fill=255, font=font)
            masks.append(np.asarray(im, np.float32) / 255)
        _atlas[key] = np.stack(masks)
    return _atlas[key]


def ramp(cell, size):
    """RAMP glyphs as atlas indices sorted by their measured ink coverage at this size."""
    key = (tuple(cell), size)
    if key not in _ramp:
        cov = atlas(cell, size)[:len(RAMP)].mean((1, 2))
        order = np.argsort(cov, kind="stable")
        _ramp[key] = (order.astype(np.int16), cov[order].astype(np.float32))
    return _ramp[key]


def draw(layer, idx, fg, bg, size):
    """Glyph grid -> HDR image (h, w, 3): glyph ink in fg, the rest of the cell in bg."""
    cw, ch = layer["cell"]
    m = atlas(layer["cell"], layer["font"])[idx][..., None]
    img = m * fg[:, :, None, None, :] + (1 - m) * bg[:, :, None, None, :]
    rows, cols = idx.shape
    img = img.transpose(0, 2, 1, 3, 4).reshape(rows * ch, cols * cw, 3)
    return img[:size[1], :size[0]]


def expand(layer, mask, size):
    cw, ch = layer["cell"]
    return np.repeat(np.repeat(mask, ch, 0), cw, 1)[:size[1], :size[0]]


def stack(parts):
    """parts: [(image, pixel_mask)] back to front; a nearer layer covers where it claims."""
    out = parts[0][0].copy()
    for img, mask in parts[1:]:
        out[mask] = img[mask]
    return out
