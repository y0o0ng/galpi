"""The still stage of the cherry-blossom lane (work/plan-street): the generated pictures cut to the frame, what each pixel is
(the object map), and the masks the moving parts need. Nothing here moves.

    st = Stage(folder)                       # folder holds picture-1.png (day), night.png, objects.png (1024x1536 each)
    st.day, st.night     float32 (1440, 1080, 3) 0..1, the frame (the 1024x1536 picture scaled to 1080 wide, rows 60..1500)
    st.k, st.names       int (1440, 1080) class index per pixel and the class names (see CLASSES)
    st.cover             float32 0..1: what stands IN FRONT of the walkers' line (pole, lamp arm, block wall with its coping,
                         the grass at its foot); a walker's alpha is multiplied by 1 - cover
    st.ids               uint8 object ids for the ASCII look (1 sky 2 object 3 foliage 4 wall 5 building 7 ground)
    st.mask(*names)      bool mask of the named classes

The object map is the generated flat-colour picture; each class is the palette colour nearest to the pixel (CLASSES).
"""
import os

import numpy as np
from PIL import Image

FW, FH = 1080, 1440
CROP_TOP = 60                     # frame row = raw row x 1.0547 - 60 (the lamp head stays in the frame)

CLASSES = {"canopy": (0, 255, 0), "trunk": (128, 64, 0), "shrub": (0, 96, 0), "building": (0, 0, 255), "farhouse": (0, 255, 255),
           "window": (255, 255, 255), "garden": (255, 0, 0), "block": (255, 128, 0), "pole": (255, 0, 255), "lamp": (128, 0, 255),
           "vending": (192, 192, 192), "ground": (255, 255, 0), "sky": (0, 0, 0)}
IDS = {"sky": 1, "pole": 2, "lamp": 2, "vending": 2, "canopy": 3, "shrub": 3, "trunk": 4, "garden": 4, "block": 4,
       "building": 5, "farhouse": 5, "window": 5, "ground": 7}


def frame_of(path, resample=Image.LANCZOS):
    """The raw 1024x1536 picture cut to the 1080x1440 frame, as a PIL RGB image."""
    im = Image.open(path).convert("RGB")
    im = im.resize((FW, round(im.height * FW / im.width)), resample)
    return im.crop((0, CROP_TOP, FW, CROP_TOP + FH))


class Stage:
    def __init__(self, folder):
        self.day = np.asarray(frame_of(os.path.join(folder, "picture-1.png"))).astype(np.float32) / 255
        self.night = np.asarray(frame_of(os.path.join(folder, "night.png"))).astype(np.float32) / 255
        o = np.asarray(frame_of(os.path.join(folder, "objects.png"), Image.NEAREST)).astype(np.int16)
        self.names = list(CLASSES)
        d = np.stack([np.abs(o - np.array(CLASSES[n], np.int16)).sum(-1) for n in self.names], -1)
        self.k = d.argmin(-1).astype(np.uint8)
        yy, xx = np.mgrid[0:FH, 0:FW]
        m = self.mask("pole", "block", "lamp") | (self.mask("garden") & (xx > 880)) | (self.mask("shrub") & (xx > 790) & (yy > 1090))
        self.cover = m.astype(np.float32)
        ids = np.zeros((FH, FW), np.uint8)
        for n, v in IDS.items():
            ids[self.k == self.names.index(n)] = v
        self.ids = ids

    def mask(self, *names):
        m = np.zeros(self.k.shape, bool)
        for n in names:
            m |= self.k == self.names.index(n)
        return m
