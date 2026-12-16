# Checks

Measure with numbers where there is a number; the owner judges the rest by eye and ear. Report what you did not check.

| Check | How | Target (tram stop) |
|---|---|---|
| Coverage | object-index pass of a still: bounding box of the pixels whose id is not a background id (0 sky, moon/stars, sea), as a share of the frame | width 80–90 %, height about 70 % (90.0 % / 68.9 %) |
| Focal colour | look at the still: is the focal object the most saturated thing, and is anything in front of it? | nothing in front |
| Seam | mean absolute difference, last frame → first frame, against the median frame-to-frame difference; on the Blender frames and on the decoded mp4 | Blender frames below the median (0.04 against 0.10); the mp4 comes out higher from compression (0.71) |
| Shimmer | mean frame-to-frame change in a region nothing moves in (a far wall, the tower) | about 0.03–0.08 |
| Timeline | `--timeline` export; after editing the timeline block, compare the new json with the old when the values should not change | identical bytes |
| Panel | frames from several events: is the live line lit, does its tag cover nothing? | — |
| Sound levels | `sound.py --report` (RMS per source) and each source alone through ffmpeg `ebur128` (LUFS); the hierarchy holds | bells about −22, signal −26, doors −29, wheels −35, waves −39, wind −48 LUFS |
| Tests | `.venv/bin/python -m unittest discover -s tests` | all pass |
| Other scenes | when a shared file changes (`encode.py`, `pixel.py`, `common.py`), render a still of another scene before and after and compare bytes | identical |

Coverage, in Python:

```python
import numpy as np; from PIL import Image
a = np.asarray(Image.open("work/<scene>/still-passes/I.png")).astype(int)
m = ~np.isin(a, (0, 9, 10)); ys, xs = np.where(m)
print((ys.max() - ys.min() + 1) / a.shape[0], (xs.max() - xs.min() + 1) / a.shape[1])
```
