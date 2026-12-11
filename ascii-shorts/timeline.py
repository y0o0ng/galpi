"""Timeline (used by ③ animate.py): what the scene looks like at time t. Every motion is periodic over the
loop length so the last frame flows into the first: the loop starts and ends on the
hero's outline alone."""
import numpy as np


def smoothstep(a, b, x):
    x = np.clip((x - a) / (b - a), 0, 1)
    return x * x * (3 - 2 * x)


def cell_times(dist, depth_gap, rng, tl):
    """Per-cell reveal, disperse and ignition times. dist and depth_gap are 0..1:
    distance from the hero on screen, and depth difference from the hero's layer."""
    order = 0.8 * dist + 0.2 * depth_gap
    noise = rng.random(dist.shape)
    b0, b1 = tl["build"]; d0, d1 = tl["disperse"]; i0, i1 = tl["ignite"]; o0, o1 = tl["lights_off"]
    return dict(
        reveal=b0 + (b1 - b0 - 0.8) * order + noise * 0.8,              # from the hero outward
        disperse=d1 - 0.5 - (d1 - d0 - 0.8) * order - noise * 0.6,      # from the outside in
        ignite=i0 + (i1 - i0 - 0.8) * dist,                              # lights near the hero first
        off=o0 + (o1 - o0 - 0.6) * (1 - dist),                           # far lights go out first
    )


def visibility(t, times):
    """rev: 0 hidden .. 1 shown; decoding: cell is mid-transition and flickers."""
    rev = smoothstep(times["reveal"], times["reveal"] + 0.35, t)
    gone = smoothstep(times["disperse"], times["disperse"] + 0.35, t)
    vis = rev * (1 - gone)
    decoding = ((rev > 0) & (rev < 1)) | ((gone > 0) & (gone < 1))
    return vis, decoding


def light_gain(t, times):
    return smoothstep(times["ignite"], times["ignite"] + 0.8, t) * (1 - smoothstep(times["off"], times["off"] + 0.6, t))


def camera(t, T, cam):
    """Push in toward the hero and come back; a small drift. Returns zoom-1 and drift (px)."""
    z = cam["zoom"] * np.sin(np.pi * t / T) ** 2
    dx = cam["drift"][0] * np.sin(2 * np.pi * t / T)
    dy = cam["drift"][1] * np.sin(4 * np.pi * t / T)
    return z, np.array([dx, dy])


def hero_pose(t, T, motion):
    """Offset (px) and rotation (rad) of the hero's own movement."""
    if motion == "swim":
        off = np.array([9 * np.sin(2 * np.pi * 2 * t / T), 6 * np.sin(2 * np.pi * 3 * t / T)])
        return off, np.radians(2.5) * np.sin(2 * np.pi * 2 * t / T + 0.6)
    if motion == "sway":
        return np.array([0.0, 0.0]), np.radians(1.5) * np.sin(2 * np.pi * 3 * t / T)
    return np.array([0.0, 0.0]), 0.0


def twinkle(t, T, k, phase, amp):
    """Sharp, sparse peaks. k is an integer cycle count per loop, so it repeats exactly."""
    return amp * np.clip(np.sin(2 * np.pi * k * t / T + phase), 0, 1) ** 8


def breath(t, T, cycles, phase, shrink):
    """Light radius factor: 1 is the original size, it only ever shrinks and returns."""
    return 1 - shrink * (1 - np.cos(2 * np.pi * cycles * t / T + phase)) / 2


def ambient(t, T, x, y):
    """Slow living shimmer over everything, periodic over the loop."""
    return (0.06 * np.sin(2 * np.pi * 3 * t / T + 0.012 * x + 0.02 * y)
            + 0.04 * np.sin(2 * np.pi * 5 * t / T - 0.018 * x + 0.008 * y))
