"""⑥ Raster: draw glyph grids with per-size atlases and stack layers back to front."""
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from shade import GLYPHS

FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"
_atlas = {}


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


def draw(layer, idx, col, size):
    """Glyph grid -> HDR image (h, w, 3), plus a per-pixel copy of a per-cell mask."""
    cw, ch = layer["cell"]
    m = atlas(layer["cell"], layer["font"])
    img = m[idx][..., None] * col[:, :, None, None, :]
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
