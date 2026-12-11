"""⑤ Post: phosphor glow (every stroke bleeds its own color), then a hue-preserving tone map."""
import numpy as np


def _box(a, r):
    k = 2 * r + 1
    for ax in (0, 1):
        pad = [(0, 0)] * a.ndim; pad[ax] = (r + 1, r)
        c = np.cumsum(np.pad(a, pad, mode="edge"), axis=ax, dtype=np.float32)
        n = c.shape[ax]
        a = (np.take(c, range(k, n), axis=ax) - np.take(c, range(0, n - k), axis=ax)) / k
    return a


def _gauss(a, sigma):
    r = max(int(round((np.sqrt(4 * sigma ** 2 + 1) - 1) / 2)), 1)   # three box passes ~ gaussian
    return _box(_box(_box(a, r), r), r)


def finish(img, glow):
    """glow: {"strength": s, "radii": [[sigma, weight], ...]}. Wide radii run at quarter size."""
    h, w, _ = img.shape
    out = img.copy()
    small = None
    for sigma, wt in glow["radii"]:
        if sigma <= 4:
            out += glow["strength"] * wt * _gauss(img, sigma)
        else:
            if small is None:
                small = img[:h // 4 * 4, :w // 4 * 4].reshape(h // 4, 4, w // 4, 4, 3).mean((1, 3))
            g = _gauss(small, sigma / 4)
            g = np.repeat(np.repeat(g, 4, 0), 4, 1)
            out[:g.shape[0], :g.shape[1]] += glow["strength"] * wt * g
    # Scale each pixel by its brightest channel: overflow stays colored instead of turning white.
    out = out / np.maximum(out.max(-1, keepdims=True), 1)
    return (np.clip(out, 0, 1) * 255).astype(np.uint8)
