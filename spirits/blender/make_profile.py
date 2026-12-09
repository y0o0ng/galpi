"""배경을 지운 병 사진(알파)에서 높이별 반지름을 뽑아 회전체 프로필(JSON)로 저장한다.
사용: uv run --with numpy --with pillow python make_profile.py <bottle.png> <out.json>
y는 위(0)→아래(1) 비율, r은 병 높이 대비 반지름 비율이다."""
import json, sys
import numpy as np
from PIL import Image

a = np.array(Image.open(sys.argv[1]))[:, :, 3] > 128
rows = np.where(a.any(1))[0]
top, bot = rows.min(), rows.max()
H = bot - top
pts = []
for y in range(top, bot + 1):
    xs = np.where(a[y])[0]
    pts.append((y - top) / H if H else 0)
radii = []
for y in range(top, bot + 1):
    xs = np.where(a[y])[0]
    radii.append((xs.max() - xs.min()) / 2 / H)
radii = np.array(radii)
# 가장자리 잡음을 줄이려고 이동 중앙값으로 다듬는다
k = 9
pad = np.pad(radii, k, mode='edge')
smooth = np.array([np.median(pad[i:i + 2 * k + 1]) for i in range(len(radii))])
n = 120
idx = np.linspace(0, len(smooth) - 1, n).astype(int)
prof = [{'y': round(float(pts[i]), 4), 'r': round(float(smooth[i]), 4)} for i in idx]
json.dump({'source': 'bottle-cutout.png 알파에서 추출', 'profile': prof}, open(sys.argv[2], 'w'), indent=1)
print('rows', H, 'max r', round(float(smooth.max()), 4), 'neck r', round(float(smooth[int(len(smooth) * 0.2)]), 4))
