"""스케치북 시험의 효과음을 만든다. 녹음 음원 없이 걸러낸 잡음으로 합성하므로 라이선스 문제가 없다.
그림과 같은 타이밍 파일(src/sketch/events.json)을 읽어 public/sfx/sketch-test.wav를 쓴다.
실행: uv run -q --with numpy --with scipy python scripts/sketch-sfx.py
"""
import json, pathlib
import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, sosfilt

SR = 48000
FPS = 30
root = pathlib.Path(__file__).resolve().parent.parent
ev = json.loads((root / 'src/sketch/events.json').read_text())
total = ev['total'] / FPS
out = np.zeros(int(SR * (total + 1)))
rng = np.random.default_rng(7)

def band(x, lo, hi):
    return sosfilt(butter(4, [lo, hi], btype='band', fs=SR, output='sos'), x)

def low(x, hi):
    return sosfilt(butter(4, hi, btype='low', fs=SR, output='sos'), x)

def env_strokes(n, rate, duty, jitter=0.3):
    """획을 긋는 리듬: 짧게 긁고 떼는 반복."""
    e = np.zeros(n)
    t = 0
    while t < n:
        length = int(SR / rate * duty * (1 + rng.uniform(-jitter, jitter)))
        gap = int(SR / rate * (1 - duty) * (1 + rng.uniform(-jitter, jitter)))
        seg = np.sin(np.linspace(0, np.pi, max(length, 2))) ** 0.6 * rng.uniform(0.6, 1.0)
        e[t:t + length] = seg[: max(0, min(length, n - t))]
        t += length + gap
    return e

def fade(x, a=0.02, b=0.05):
    n = len(x); ia = int(SR * a); ib = int(SR * b)
    x[:ia] *= np.linspace(0, 1, ia); x[n - ib:] *= np.linspace(1, 0, ib)
    return x

def synth(kind, dur):
    n = int(SR * dur)
    w = rng.standard_normal(n)
    if kind == 'pencil':   # 연필: 높은 대역의 사각거림
        return fade(band(w, 2500, 9000) * env_strokes(n, 7, 0.75) * 0.22)
    if kind == 'pen':      # 펜 글씨: 조금 낮고 끊김이 잦다
        return fade(band(w, 1500, 6000) * env_strokes(n, 9, 0.6) * 0.2)
    if kind == 'marker':   # 마커: 굵고 미끄러지는 소리
        return fade(band(w, 600, 3500) * env_strokes(n, 3, 0.85, 0.15) * 0.28)
    if kind == 'brush':    # 붓: 낮고 부드럽게 부풀었다 사라진다
        e = np.sin(np.linspace(0, np.pi, n)) ** 1.5
        return fade(band(w, 250, 1800) * e * 0.18, 0.1, 0.2)
    if kind == 'paper':    # 종이 위로 시선이 미끄러질 때
        e = np.sin(np.linspace(0, np.pi, n)) ** 2
        return fade(low(band(w, 150, 5000), 3000) * e * 0.12, 0.1, 0.3)
    if kind == 'tape':     # 사진을 붙이는 짧은 탁 소리
        e = np.exp(-np.linspace(0, 30, n))
        thump = np.sin(2 * np.pi * 110 * np.arange(n) / SR) * np.exp(-np.linspace(0, 18, n))
        return band(w, 800, 7000) * e * 0.35 + thump * 0.25
    return np.zeros(n)

for key, e in ev['events'].items():
    kind = e['kind']
    if kind == 'none':
        continue
    a = e['from'] / FPS
    dur = (e['to'] - e['from']) / FPS + (0.25 if kind == 'tape' else 0)
    s = synth(kind, dur)
    i = int(a * SR)
    out[i:i + len(s)] += s[: len(out) - i]

# 아주 옅은 방 소리(종이 위 조용한 공간감)
room = low(rng.standard_normal(len(out)), 400) * 0.006
out = out + room
peak = np.max(np.abs(out))
if peak > 0.9:
    out *= 0.9 / peak
dst = root / 'public/sfx/sketch-test.wav'
dst.parent.mkdir(parents=True, exist_ok=True)
wavfile.write(dst, SR, (out * 32767).astype(np.int16))
print(dst, f'{len(out) / SR:.1f}s peak {peak:.2f}')
