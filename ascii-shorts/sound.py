"""Sound effects for the loop scenes, as parts: a kinds table (one entry = one sound), the scene file maps events to kinds, and the mix is a
seamless 48 kHz loop that is muxed into the mp4. Music is not made here (it is added in the app when posting).

python sound.py <scene.json> --timeline <timeline.json> --out <wav> [--report]

Taste copied from the reels sound kit (reels/px/sfxkit.py, nothing imported): triangle waves and low-passed noise only, every sound
low-passed at -12 dB/oct, fundamentals mostly in 150-800 Hz, a tail on everything, nothing piercing. Levels are the RMS of the sound's
active part (samples above -40 dB of its peak). Levels are a hierarchy, not one level: event sounds in front (-30..-20 dB), what runs
underneath (beds, follow) below -30 dB, broadband noise (wind, wheels) lower still because it sounds louder at the same number.

KINDS: one entry per sound, a dict with a "form":
  hit     a short sound made of layers; the table entry says everything about it
            layers   [{"wave": "tri"|"noise", "f": hz or [from, to] (tri), "glide": s (time constant of the glide to `to`),
                       "at": s offset in the sound, "len": s, "a": attack s, "tau": s (exponential decay), "hann": True (a hanning
                       window instead of a decay), "fc": low-pass hz, "gain": relative level, "seed": noise seed}]
            tail     {"delay": s, "fb": 0..1, "taps": n}  a short echo so the sound lingers in the air and does not stop dead
            db       RMS of the active part     anchor  s of the sound that lands on the event's moment (a door's thump)
            cycle    pitch multipliers used in turn at each repeat of a repeating event (two crossing lamps, two pitches)
  bed     seamless noise bed over the whole loop: layers [{"fc", "gain", "mod": [[periods per loop, depth, phase], ...], "seed"}], db
  follow  continuous sound whose level follows a control curve of the timeline: "control" (a key of the timeline json, one value per
          frame), "smooth" (hz of the smoothing, circular), layers as in a bed (their level follows the control), "clack" {"spacing":
          control units between two joints, "fc", "tau", "gain"} for rail joints, db (RMS where the control is above 5 % of its maximum)
Adding a kind is adding an entry here and naming it in the scene file's "sound" section.

Scene file section:
"sound": {"events": {"<timeline event>": {"kind": "<KINDS key>", "when": "start" | "repeat" | "continuous", "offset": frames, "pitch": x}  (or a list of them)},
          "beds": ["<KINDS key>", ...], "ceiling_db": -1, "lufs": -25 (optional: the whole mix raised to this integrated loudness)}
`repeat` = at the event's start and every `period` frames after it until its end (the lamps flip: one ding per flip).
Whatever would ring past the end of the loop wraps to its start, like the beds.
"""
import argparse, json, pathlib, subprocess, wave
import numpy as np

SR = 48000
ACTIVE = 0.01                                   # "active" = samples above 1 % of the peak (-40 dB)

KINDS = {
    "crossing_bell": {"form": "hit", "db": -24, "cycle": [1.0, 1.19],          # one ding per lamp flip, the two lamps a minor third apart
                      "layers": [{"wave": "tri", "f": 659, "len": 0.5, "a": 0.002, "tau": 0.11, "fc": 2600, "gain": 1.0},
                                 {"wave": "tri", "f": 1820, "len": 0.3, "a": 0.002, "tau": 0.05, "fc": 2600, "gain": 0.28}],
                      "tail": {"delay": 0.09, "fb": 0.3, "taps": 2}},
    "tram_bell": {"form": "hit", "db": -22,                                    # two soft dings (arrival, departure)
                  "layers": [{"wave": "tri", "f": 523, "at": 0.0, "len": 0.7, "a": 0.003, "tau": 0.2, "fc": 1900, "gain": 1.0},
                             {"wave": "tri", "f": 1440, "at": 0.0, "len": 0.4, "a": 0.003, "tau": 0.08, "fc": 1900, "gain": 0.25},
                             {"wave": "tri", "f": 523, "at": 0.3, "len": 0.8, "a": 0.003, "tau": 0.24, "fc": 1900, "gain": 0.9},
                             {"wave": "tri", "f": 1440, "at": 0.3, "len": 0.4, "a": 0.003, "tau": 0.08, "fc": 1900, "gain": 0.22}],
                  "tail": {"delay": 0.14, "fb": 0.3, "taps": 3}},
    "door_open": {"form": "hit", "db": -26, "anchor": 0.03,                    # a low thump and an air hiss that opens up
                  "layers": [{"wave": "tri", "f": [150, 62], "glide": 0.05, "at": 0.0, "len": 0.2, "a": 0.004, "tau": 0.06, "fc": 420,
                              "gain": 1.0},
                             {"wave": "noise", "at": 0.02, "len": 0.4, "hann": True, "fc": 1300, "gain": 0.5, "seed": 11}],
                  "tail": {"delay": 0.07, "fb": 0.25, "taps": 2}},
    "door_close": {"form": "hit", "db": -26, "anchor": 0.34,                   # the hiss first, the thump where the leaves meet
                   "layers": [{"wave": "noise", "at": 0.0, "len": 0.34, "a": 0.2, "tau": 0.12, "fc": 1300, "gain": 0.45, "seed": 12},
                              {"wave": "tri", "f": [130, 55], "glide": 0.05, "at": 0.34, "len": 0.2, "a": 0.004, "tau": 0.06,
                               "fc": 420, "gain": 1.0}],
                   "tail": {"delay": 0.07, "fb": 0.25, "taps": 2}},
    "waves": {"form": "bed", "db": -37,                                        # swell every 3 s (8 per loop), foam a little after the crest
              "layers": [{"fc": 420, "gain": 1.0, "mod": [[8, 0.7, 0.0], [3, 0.2, 1.1]], "seed": 1},
                         {"fc": 1700, "gain": 0.35, "mod": [[8, 0.9, 0.9]], "seed": 2}]},
    "wind": {"form": "bed", "db": -46,                                         # slow gusts: 3 and 5 per loop
             "layers": [{"fc": 300, "gain": 1.0, "mod": [[3, 0.5, 0.4], [5, 0.3, 2.0]], "seed": 3},
                        {"fc": 800, "gain": 0.4, "mod": [[5, 0.8, 1.0]], "seed": 4}]},
    "pond_water": {"form": "bed", "db": -40,                                    # slow lapping, softer and higher than the waves: 14 and 23 swells per loop
                   "layers": [{"fc": 800, "gain": 1.0, "mod": [[14, 0.5, 0.0], [23, 0.3, 1.7]], "seed": 21},
                              {"fc": 2400, "gain": 0.22, "mod": [[17, 0.7, 0.8]], "seed": 22}]},
    "plop_in": {"form": "hit", "db": -30,                                      # a koi slips under a pad: a low "blub" (a bubble's ring with a small rise,
                "layers": [{"wave": "tri", "f": [400, 600], "glide": 0.020, "at": 0.0, "len": 0.11, "a": 0.002, "tau": 0.035, "fc": 510, "gain": 1.0},
                           {"wave": "noise", "at": 0.0, "len": 0.015, "hann": True, "fc": 2500, "gain": 0.12, "seed": 7},     # a tiny touch of the surface
                           {"wave": "tri", "f": [650, 900], "glide": 0.012, "at": 0.05, "len": 0.06, "a": 0.002, "tau": 0.016, "fc": 765, "gain": 0.2}],
                "tail": {"delay": 0.05, "fb": 0.15, "taps": 2}},                     # low-passed under its top: a big rise reads as a game "boing")
    "plop_out": {"form": "hit", "db": -30,                                     # it comes out: the same blub, lower and a little longer
                 "layers": [{"wave": "tri", "f": [320, 470], "glide": 0.024, "at": 0.0, "len": 0.13, "a": 0.003, "tau": 0.042, "fc": 400, "gain": 1.0},
                            {"wave": "noise", "at": 0.0, "len": 0.02, "hann": True, "fc": 1800, "gain": 0.1, "seed": 8},
                            {"wave": "tri", "f": [520, 720], "glide": 0.014, "at": 0.06, "len": 0.06, "a": 0.002, "tau": 0.018, "fc": 610, "gain": 0.18}],
                 "tail": {"delay": 0.06, "fb": 0.15, "taps": 2}},
    "wheels": {"form": "follow", "db": -33, "control": "tram_speed", "smooth": 0.8,   # rumble and rail joints, as loud as the tram is fast
               "layers": [{"fc": 170, "gain": 1.0, "seed": 5}, {"fc": 520, "gain": 0.5, "seed": 6, "power": 2.0}],
               "clack": {"spacing": 3.0, "fc": 650, "tau": 0.018, "gain": 0.8}},
    # ---- plan-street (a lane under cherry trees): footsteps, the street lamp, the wind that follows the gusts. Candidates a/b/c differ
    # on purpose (soft / gritty / dark); the scene file names the one in use.
    "step_soft_a": {"form": "hit", "db": -27,                                  # a soft sole on a carpet of petals: a low thump and a brief scuff
                    "layers": [{"wave": "tri", "f": [120, 70], "glide": 0.03, "at": 0.0, "len": 0.16, "a": 0.004, "tau": 0.045, "fc": 320, "gain": 1.0},
                               {"wave": "noise", "at": 0.0, "len": 0.07, "hann": True, "fc": 1100, "gain": 0.35, "seed": 31},
                               {"wave": "noise", "at": 0.01, "len": 0.05, "hann": True, "fc": 2500, "gain": 0.1, "seed": 32}],
                    "tail": {"delay": 0.09, "fb": 0.2, "taps": 2}},
    "step_soft_b": {"form": "hit", "db": -27,                                  # dry grit: heel tick, a scrape, a toe tick (brighter, thinner)
                    "layers": [{"wave": "tri", "f": [140, 85], "glide": 0.025, "at": 0.0, "len": 0.1, "a": 0.003, "tau": 0.03, "fc": 450, "gain": 0.7},
                               {"wave": "noise", "at": 0.0, "len": 0.03, "hann": True, "fc": 3000, "gain": 0.5, "seed": 33},
                               {"wave": "noise", "at": 0.06, "len": 0.06, "hann": True, "fc": 2200, "gain": 0.3, "seed": 34},
                               {"wave": "noise", "at": 0.12, "len": 0.03, "hann": True, "fc": 2800, "gain": 0.22, "seed": 35}],
                    "tail": {"delay": 0.1, "fb": 0.15, "taps": 2}},
    "step_soft_c": {"form": "hit", "db": -27,                                  # a padded thud: low, rounder, longer, a little room
                    "layers": [{"wave": "tri", "f": [95, 55], "glide": 0.05, "at": 0.0, "len": 0.26, "a": 0.008, "tau": 0.08, "fc": 220, "gain": 1.0},
                               {"wave": "noise", "at": 0.0, "len": 0.1, "hann": True, "fc": 600, "gain": 0.25, "seed": 36}],
                    "tail": {"delay": 0.12, "fb": 0.25, "taps": 3}},
    "lamp_on_a": {"form": "hit", "db": -26, "anchor": 0.0,                     # the relay clicks, again at the two flickers, a mains hum swells in
                  "layers": [{"wave": "noise", "at": 0.0, "len": 0.012, "hann": True, "fc": 2500, "gain": 0.9, "seed": 41},
                             {"wave": "tri", "f": 80, "at": 0.0, "len": 0.12, "a": 0.003, "tau": 0.03, "fc": 300, "gain": 0.6},
                             {"wave": "noise", "at": 0.2, "len": 0.01, "hann": True, "fc": 2500, "gain": 0.5, "seed": 42},
                             {"wave": "noise", "at": 0.42, "len": 0.01, "hann": True, "fc": 2500, "gain": 0.4, "seed": 43},
                             {"wave": "tri", "f": 100, "at": 0.15, "len": 0.8, "a": 0.2, "tau": 0.35, "fc": 500, "gain": 0.5}],
                  "tail": {"delay": 0.1, "fb": 0.25, "taps": 2}},
    "lamp_on_b": {"form": "hit", "db": -26, "anchor": 0.0,                     # a low thunk and a ballast whine that rises while the lamp warms
                  "layers": [{"wave": "tri", "f": [100, 60], "glide": 0.03, "at": 0.0, "len": 0.2, "a": 0.003, "tau": 0.05, "fc": 300, "gain": 0.9},
                             {"wave": "tri", "f": [180, 520], "glide": 0.3, "at": 0.05, "len": 0.85, "a": 0.1, "tau": 0.35, "fc": 700, "gain": 0.35}],
                  "tail": {"delay": 0.12, "fb": 0.25, "taps": 2}},
    "lamp_on_c": {"form": "hit", "db": -29, "anchor": 0.0,                     # three thin ticks, then a faint glassy shimmer (the filament)
                  "layers": [{"wave": "noise", "at": 0.0, "len": 0.008, "hann": True, "fc": 2600, "gain": 0.8, "seed": 44},
                             {"wave": "noise", "at": 0.2, "len": 0.008, "hann": True, "fc": 2600, "gain": 0.6, "seed": 45},
                             {"wave": "noise", "at": 0.42, "len": 0.008, "hann": True, "fc": 2600, "gain": 0.5, "seed": 46},
                             {"wave": "tri", "f": 1480, "at": 0.42, "len": 0.65, "a": 0.05, "tau": 0.3, "fc": 2000, "gain": 0.15}],
                  "tail": {"delay": 0.12, "fb": 0.3, "taps": 2}},
    "lane_wind_a": {"form": "follow", "db": -44, "control": "wind", "smooth": 1.5,  # air along a lane, louder in the gusts the petals ride on
                    "layers": [{"fc": 350, "gain": 1.0, "seed": 51}, {"fc": 1100, "gain": 0.35, "seed": 52, "power": 1.5}]},
    "lane_wind_b": {"form": "follow", "db": -46, "control": "wind", "smooth": 1.5,  # higher: wind in leaves, a hiss that grows with the gust
                    "layers": [{"fc": 800, "gain": 1.0, "seed": 53}, {"fc": 2400, "gain": 0.5, "seed": 54, "power": 1.8}]},
    "lane_wind_c": {"form": "follow", "db": -42, "control": "wind", "smooth": 2.0,  # darker: a low rumble between the walls, hardly any hiss
                    "layers": [{"fc": 180, "gain": 1.0, "seed": 55}, {"fc": 450, "gain": 0.5, "seed": 56, "power": 1.3}]},
}


# ---------------- materials ----------------
def lowpass(x, fc, poles=2):
    """The signal through `poles` one-pole low-passes (-6 dB/oct each), by FFT: circular, so a looped signal stays seamless."""
    n = len(x)
    f = np.fft.rfftfreq(n, 1 / SR)
    return np.fft.irfft(np.fft.rfft(x) / (1 + 1j * f / fc) ** poles, n)


def padded_lowpass(x, fc):
    """The same for a one-shot: padded with silence so the filter's ring does not wrap to the start."""
    pad = int(SR * min(1.0, 8 / fc * 20 + 0.05))
    return lowpass(np.concatenate([x, np.zeros(pad)]), fc)[:len(x) + pad]


def active_rms_db(x, mask=None):
    if mask is None:
        mask = np.abs(x) > ACTIVE * np.abs(x).max()
    return 20 * np.log10(np.sqrt(np.mean(x[mask] ** 2)) + 1e-12)


def to_db(x, db, mask=None):
    return x * 10 ** ((db - active_rms_db(x, mask)) / 20)


def triangle(f, n):
    """A triangle wave of n samples; f is a number of Hz or an array of Hz per sample."""
    ph = np.cumsum(np.broadcast_to(np.asarray(f, float), (n,)) / SR) % 1
    return 4 * np.abs(ph - 0.5) - 1


# ---------------- forms ----------------
def hit(kind, k=0):
    """One strike of a `hit` kind; k is the repeat index (it picks the pitch from `cycle`)."""
    mult = kind.get("cycle", [1.0])[k % len(kind.get("cycle", [1.0]))]
    parts = []
    for L in kind["layers"]:
        n = int(L["len"] * SR)
        t = np.arange(n) / SR
        if L["wave"] == "tri":
            f = L["f"]
            f = np.asarray(f[1] + (f[0] - f[1]) * np.exp(-t / L["glide"]) if isinstance(f, list) else f, float) * mult
            x = triangle(f, n)
        else:
            x = np.random.default_rng(L.get("seed", 0)).standard_normal(n)
        if L.get("hann"):
            e = np.hanning(n)
        else:
            e = np.minimum(1.0, t / max(L.get("a", 0.005), 1e-4)) * np.exp(-t / L["tau"])
        e = e * np.minimum(1.0, (n - np.arange(n)) / (0.01 * SR))               # no click at the end
        y = padded_lowpass(x * e, L["fc"] * (mult if L["wave"] == "tri" else 1.0)) * L.get("gain", 1.0)
        parts.append((int(L.get("at", 0.0) * SR), y))
    tl = kind.get("tail", {"delay": 0.0, "fb": 0.0, "taps": 0})
    d, taps = int(tl["delay"] * SR), tl["taps"]
    total = max(a + len(y) for a, y in parts) + d * taps
    out = np.zeros(total)
    for a, y in parts:
        for j in range(taps + 1):
            out[a + d * j:a + d * j + len(y)] += y * tl["fb"] ** j
    keep = np.nonzero(np.abs(out) > 1e-4 * np.abs(out).max())[0][-1] + 1       # drop the silent end
    out = out[:keep] * np.minimum(1.0, (keep - np.arange(keep)) / (0.02 * SR))
    return to_db(out, kind["db"])


def bed(kind, frames, fps):
    """A seamless noise bed of `frames` frames: filtered noise whose level swells a whole number of times per loop."""
    n = int(round(frames / fps * SR))
    t = np.arange(n) / n
    out = np.zeros(n)
    for L in kind["layers"]:
        x = lowpass(np.random.default_rng(L["seed"]).standard_normal(n), L["fc"])
        x /= x.std()
        g = np.ones(n)
        for per, depth, ph in L.get("mod", []):
            g *= 1 - depth * 0.5 * (1 - np.sin(2 * np.pi * (per * t + ph / (2 * np.pi))))   # periodic over the loop, never silent at depth < 1
        out += x * g * L["gain"]
    return to_db(out, kind["db"], np.ones(n, bool))


def follow(kind, tl):
    """A continuous sound whose level follows tl[kind["control"]] (one value per frame), circularly smoothed."""
    frames, fps = tl["frames"], tl["fps"]
    n = int(round(frames / fps * SR))
    c = np.asarray(tl[kind["control"]], float)
    g = np.interp((np.arange(n) + 0.5) / SR * fps - 0.5, np.arange(frames), c, period=frames)   # per sample, wrapping at the loop
    g = np.maximum(lowpass(g, kind["smooth"]), 0) / max(c.max(), 1e-9)
    out = np.zeros(n)
    for L in kind["layers"]:
        x = lowpass(np.random.default_rng(L["seed"]).standard_normal(n), L["fc"])
        out += x / x.std() * g ** L.get("power", 1.0) * L["gain"]
    ck = kind.get("clack")
    if ck:
        dist = np.cumsum(g * c.max() * fps / SR)                                      # control units travelled
        hits = np.nonzero(np.diff(np.floor(dist / ck["spacing"])) > 0)[0]
        m = int(0.12 * SR)
        burst = lowpass(np.random.default_rng(9).standard_normal(m), ck["fc"]) * np.exp(-np.arange(m) / SR / ck["tau"])
        burst /= np.abs(burst).max()
        clk = np.zeros(n + m)
        for h in hits:
            clk[h:h + m] += burst * g[h] ** 0.7
            clk[h + int(0.075 * SR):h + int(0.075 * SR) + m - int(0.075 * SR)] += burst[:m - int(0.075 * SR)] * 0.6 * g[h] ** 0.7   # the second bogie
        clk[:m] += clk[n:]                                                                # a joint's ring at the loop end wraps to the start
        out += clk[:n] * ck["gain"] * out.std() * 2
    return to_db(out, kind["db"], g > 0.05)


# ---------------- the mix ----------------
def place(buf, x, t0):
    """Add x into the circular buffer starting at t0 seconds (what would run past the end wraps to the start)."""
    n = len(buf)
    i0 = int(round(t0 * SR)) % n
    idx = (i0 + np.arange(len(x))) % n
    np.add.at(buf, idx, x)


def schedule(ev, spec, tl):
    """[(seconds, repeat index)] at which an event's sound lands."""
    fps = tl["fps"]
    off = spec.get("offset", 0)
    if spec["when"] == "start":
        return [((ev["start"] + off) / fps, 0)]
    if spec["when"] == "repeat":
        per = ev["period"]
        return [((f + off) / fps, k) for k, f in enumerate(range(ev["start"], ev["end"], per))]
    raise ValueError(spec["when"])


def mix(scene, tl, kinds=None):
    """(signal, report): the whole loop's sound as float samples at the ceiling, and a list of dicts with every source's RMS dB."""
    kinds = kinds or KINDS
    cfg = scene["sound"]
    n = int(round(tl["frames"] / tl["fps"] * SR))
    buf = np.zeros(n)
    rep = []
    for name in cfg.get("beds", []):
        x = bed(kinds[name], tl["frames"], tl["fps"])
        place(buf, x, 0)
        rep.append({"source": name, "kind": name, "form": "bed", "rms_db": round(active_rms_db(x, np.ones(n, bool)), 1), "at": []})
    ev = {e["name"]: e for e in tl["events"]}
    for en, specs in cfg["events"].items():
        e = ev[en]
        for spec in specs if isinstance(specs, list) else [specs]:
            kind = kinds[spec["kind"]]
            if "pitch" in spec:                                                 # one pitch for this event (a koi's own plop)
                kind = {**kind, "cycle": [spec["pitch"] * c for c in kind.get("cycle", [1.0])]}
            if spec["when"] == "continuous":
                x = follow(kind, tl)
                place(buf, x, 0)
                rep.append({"source": en, "kind": spec["kind"], "form": "follow",
                            "rms_db": round(active_rms_db(x, np.abs(x) > 1e-3 * np.abs(x).max()), 1), "at": [e["start"]]})
                continue
            at = []
            for t, k in schedule(e, spec, tl):
                x = hit(kind, k)
                place(buf, x, t - kind.get("anchor", 0.0))
                at.append(round(t * tl["fps"]))
            rep.append({"source": en, "kind": spec["kind"], "form": "hit", "rms_db": round(active_rms_db(x), 1), "at": at})
    if "lufs" in cfg:                                                           # optional: the whole mix raised to this integrated loudness
        buf = to_lufs(buf, cfg["lufs"], cfg.get("ceiling_db", -1.0))
    return limit(buf, cfg.get("ceiling_db", -1.0)), rep


def limit(x, ceiling_db):
    """Soft limiter: below 70 % of the ceiling nothing changes; above, a tanh knee that never passes the ceiling."""
    c = 10 ** (ceiling_db / 20)
    k = 0.7 * c
    a = np.abs(x)
    over = a > k
    y = x.copy()
    y[over] = np.sign(x[over]) * (k + (c - k) * np.tanh((a[over] - k) / (c - k)))
    return y


def to_lufs(x, target, ceiling_db=-1.0):
    """x scaled (before the limiter) so that limit(x) measures `target` LUFS integrated (ffmpeg ebur128); a few passes because the limiter bends peaks."""
    import tempfile
    g = 1.0
    with tempfile.TemporaryDirectory() as d:
        for _ in range(4):
            write_wav(pathlib.Path(d) / "m.wav", limit(x * g, ceiling_db))
            diff = target - loudness(pathlib.Path(d) / "m.wav")["lufs"]
            if abs(diff) < 0.05:
                break
            g *= 10 ** (diff / 20)
    return x * g


def write_wav(path, x):
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes((np.clip(x, -1, 1) * 32767).astype(np.int16).tobytes())


def loudness(path):
    """Integrated loudness (LUFS), true peak (dBTP) and loudness range of a media file, from ffmpeg's ebur128."""
    r = subprocess.run(["ffmpeg", "-nostats", "-i", str(path), "-af", "ebur128=peak=true", "-f", "null", "-"], capture_output=True, text=True)
    t = r.stderr.split("Summary:")[-1]
    pick = lambda key: float(t.split(key)[1].split()[0])
    return {"lufs": pick("I:"), "lra": pick("LRA:"), "true_peak_db": pick("Peak:")}


def main():
    p = argparse.ArgumentParser()
    p.add_argument("scene")
    p.add_argument("--timeline", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--report", action="store_true")
    a = p.parse_args()
    scene = json.loads(pathlib.Path(a.scene).read_text())
    tl = json.loads(pathlib.Path(a.timeline).read_text())
    x, rep = mix(scene, tl)
    out = pathlib.Path(a.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    write_wav(out, x)
    print(f"{out}: {len(x) / SR:.2f} s, peak {20 * np.log10(np.abs(x).max()):.1f} dBFS, rms {20 * np.log10(np.sqrt(np.mean(x ** 2))):.1f} dBFS")
    if a.report:
        for r in rep:
            print(f"  {r['source']:<14} {r['kind']:<14} {r['form']:<7} {r['rms_db']:>6} dB  at frames {r['at']}")


if __name__ == "__main__":
    main()
