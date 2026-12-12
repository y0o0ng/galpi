"""What each part of a code scene is made of, found without a segmentation model.

source.py asks the image model to edit the still scene into a flat color-coded material map of the
same framing (work/<scene>/material.png); the edit keeps every outline where it is. Each pixel goes
to the nearest palette color. The renderer reads the result as a style per cell (look.styles), so a
sea can be drawn in horizontal strokes and leaves in round ones.

Style ids (0: none, the look's own glyphs): see STYLES.
"""
import numpy as np
from PIL import Image
from analyze import PW, PH, cover

STYLES = ["none", "sky", "sea", "object", "foliage", "wall", "building", "ground", "hero"]
PALETTE = {"sky": (0, 0, 0), "sea": (0, 1, 1), "foliage": (0, 1, 0), "building": (0, 0, 1),
           "wall": (1, 0, 0), "ground": (1, 1, 0), "object": (1, 0, 1)}
MATERIAL_PROMPT = (
    "Turn this image into a flat color-coded material map of the same scene. Keep the exact same framing: "
    "every region keeps exactly its position, size and outline. Fill each region with one flat color, no "
    "shading, no texture, no outlines, no other colors: sky and clouds pure black (#000000); sea, lakes, "
    "rivers and any water pure cyan (#00FFFF); trees, blossoms, leaves, bushes, ivy, grass, flowers and plants "
    "pure green (#00FF00); houses and buildings including their roofs, walls, windows, doors, awnings and "
    "balconies pure blue (#0000FF); stone, brick or concrete retaining walls and fences pure red (#FF0000); "
    "roads, sidewalks, curbs, railway tracks, gravel, stairs and bare ground pure yellow (#FFFF00); poles, "
    "wires, signals, signs, machines, vehicles, furniture and every other object pure magenta (#FF00FF).")


def style_map(work):
    """The material map as style ids at frame size (uint8)."""
    m = np.asarray(cover(Image.open(work / "material.png").convert("RGB"), PW, PH), np.float32) / 255
    names = list(PALETTE)
    pal = np.array([PALETTE[k] for k in names], np.float32)
    lab = np.linalg.norm(m[..., None, :] - pal, axis=-1).argmin(-1)
    ids = np.array([STYLES.index(k) for k in names], np.uint8)
    return ids[lab]
