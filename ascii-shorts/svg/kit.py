"""Parametric SVG parts for the koi pond. Every part returns one SVG fragment (a string) wrapped in a <g> with a part id.

Modes: "color" (the picture), "ids" (flat grey value = id, no gradients/blur/opacity), "shadow" (flat black silhouette).
Coordinates are pixels of the 1080x1440 frame; koi are drawn in their own local frame (head up, centred) and placed by
translate+rotate. All randomness comes from the seed argument.
"""
import math
import random

import numpy as np

ID_WATER, ID_FLOOR, ID_KOI, ID_PAD, ID_LOTUS, ID_GLARE = 0, 1, 2, 3, 4, 5
HEIGHT_PX_PER_LEVEL = 0.25    # height pass: one grey level = this many pixels of height


def f(x):
    return f"{x:.1f}".rstrip("0").rstrip(".") if abs(x) >= 0.05 else "0"


def hexrgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def mix(a, b, t):
    t = max(0.0, min(1.0, t))
    ra, rb = hexrgb(a), hexrgb(b)
    return "#%02x%02x%02x" % tuple(round(ra[i] + (rb[i] - ra[i]) * t) for i in range(3))


def flat(mode, idv):
    if mode == "ids":
        return f"rgb({idv},{idv},{idv})"
    return "#000"


def el(mode, tag, geom, idv, fill=None, stroke=None, sw=None, op=None, extra=""):
    """One shape. In flat modes only filled shapes survive and carry the flat colour."""
    if mode != "color":
        if fill is None or fill == "none":
            return ""
        return f'<{tag} {geom} fill="{flat(mode, idv)}"/>'
    a = f'<{tag} {geom} fill="{fill if fill else "none"}"'
    if stroke:
        a += f' stroke="{stroke}" stroke-width="{f(sw or 1)}" stroke-linejoin="round" stroke-linecap="round"'
    if op is not None:
        a += f' opacity="{op:.3f}"'
    return a + (" " + extra if extra else "") + "/>"


def grp(mode, pid, inner, transform="", **attrs):
    a = f'<g id="{pid}"'
    if transform:
        a += f' transform="{transform}"'
    if mode == "color":
        for k, v in attrs.items():
            a += f' {k.replace("_", "-")}="{v}"'
    return a + f">{inner}</g>"


def smooth(pts, closed=True, k=0.5):
    """Catmull-Rom through points -> cubic bezier path data."""
    n = len(pts)
    d = f"M{f(pts[0][0])},{f(pts[0][1])}"
    rng = range(n) if closed else range(n - 1)
    for i in rng:
        p0 = pts[(i - 1) % n] if (closed or i > 0) else pts[i]
        p1, p2 = pts[i], pts[(i + 1) % n]
        p3 = pts[(i + 2) % n] if (closed or i + 2 < n) else p2
        c1 = (p1[0] + (p2[0] - p0[0]) * k / 3 * 1.0, p1[1] + (p2[1] - p0[1]) * k / 3 * 1.0)
        c2 = (p2[0] - (p3[0] - p1[0]) * k / 3 * 1.0, p2[1] - (p3[1] - p1[1]) * k / 3 * 1.0)
        d += f"C{f(c1[0])},{f(c1[1])} {f(c2[0])},{f(c2[1])} {f(p2[0])},{f(p2[1])}"
    return d + ("Z" if closed else "")


def poly(pts, closed=True):
    return "M" + "L".join(f"{f(x)},{f(y)}" for x, y in pts) + ("Z" if closed else "")


# ------------------------------------------------------------------ water

def water(w=1080, h=1440, mode="color", sun=(170, 70)):
    """Base water: deep teal, lighter in the middle left, darker bottom right."""
    if mode != "color":
        return grp(mode, "water", "")
    inner = (
        '<defs>'
        f'<linearGradient id="wb" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="{w}" y2="{h}">'
        '<stop offset="0" stop-color="#2f8f78"/><stop offset="0.38" stop-color="#1d6c64"/>'
        '<stop offset="0.75" stop-color="#0f4b50"/><stop offset="1" stop-color="#0a3a42"/></linearGradient>'
        f'<radialGradient id="wm" gradientUnits="userSpaceOnUse" cx="{w*0.3}" cy="{h*0.42}" r="{w*0.62}">'
        '<stop offset="0" stop-color="#3aa38a" stop-opacity="0.45"/><stop offset="1" stop-color="#3aa38a" stop-opacity="0"/></radialGradient>'
        f'<radialGradient id="wd" gradientUnits="userSpaceOnUse" cx="{w*0.78}" cy="{h*0.6}" r="{w*0.5}">'
        '<stop offset="0" stop-color="#062c34" stop-opacity="0.55"/><stop offset="1" stop-color="#062c34" stop-opacity="0"/></radialGradient>'
        '</defs>'
        f'<rect width="{w}" height="{h}" fill="url(#wb)"/>'
        f'<rect width="{w}" height="{h}" fill="url(#wm)"/>'
        f'<rect width="{w}" height="{h}" fill="url(#wd)"/>'
    )
    return grp(mode, "water", inner)


# ------------------------------------------------------------------ light on the water

def _blob(cx, cy, r, rnd, wob=0.2, n=8):
    a0 = rnd.random() * 6.283
    pts = []
    for i in range(n):
        a = a0 + 6.283 * i / n
        rr = r * (1 + (rnd.random() * 2 - 1) * wob)
        pts.append((cx + math.cos(a) * rr, cy + math.sin(a) * rr * 0.9))
    return pts


def _near(x, y, sun):
    return max(0.0, 1 - math.hypot(x - sun[0], (y - sun[1]) * 0.7) / 760)


def ripples(w=1080, h=1440, seed=1, layer="floor", sun=(170, 70), mode="color", strokes=None):
    """The caustic net. layer 'floor' sits under the fish: cells of varied brightness (lit and dark) with pale edges.
    layer 'surface' passes over them: a faint net plus the bright strokes (see surface_strokes), which are also what
    the id pass uses to cut the water id through the koi."""
    if mode != "color":
        return grp(mode, f"ripples-{layer}", "")
    rnd = random.Random(seed)
    sp = 62 if layer == "floor" else 84
    out = []
    for gy in range(-1, int(h / sp) + 2):
        for gx in range(-1, int(w / sp) + 2):
            cx = gx * sp + (gy % 2) * sp * 0.5 + (rnd.random() - 0.5) * sp * 0.5
            cy = gy * sp * 0.9 + (rnd.random() - 0.5) * sp * 0.5
            near = _near(cx, cy, sun)
            r = sp * (0.5 + rnd.random() * 0.22)
            d = smooth(_blob(cx, cy, r, rnd))
            if layer == "floor":
                u = rnd.random()
                if u < 0.45:                                     # dark pebble-like cell
                    out.append(f'<path d="{d}" fill="#04262f" opacity="{0.07 + rnd.random() * 0.15:.3f}"/>')
                elif u < 0.9:                                    # lit cell, warmer and stronger near the sun
                    col = mix("#a8f0d0", "#ffe86a", near * 1.5)
                    out.append(f'<path d="{d}" fill="{col}" opacity="{0.02 + rnd.random() * 0.09 + near * 0.30 * rnd.random():.3f}"/>')
                col = mix("#9fe6c8", "#fff0a0", near * 1.4)
                out.append(f'<path d="{d}" fill="none" stroke="{col}" stroke-width="{1.0 + rnd.random() * 1.8 + near * 1.6:.1f}" '
                           f'opacity="{0.06 + near * 0.30 + rnd.random() * 0.14:.3f}"/>')
            else:
                if rnd.random() < 0.5:
                    col = mix("#b8f0d8", "#fff4b0", near * 1.4)
                    out.append(f'<path d="{d}" fill="none" stroke="{col}" stroke-width="{1.0 + rnd.random() * 1.0:.1f}" '
                               f'opacity="{0.08 + near * 0.22 + rnd.random() * 0.06:.3f}"/>')
    inner = ('<defs><filter id="rpb-%s" x="0" y="0" width="100%%" height="100%%"><feGaussianBlur stdDeviation="%s"/></filter>'
             '<filter id="rps-%s" x="-5%%" y="-5%%" width="110%%" height="110%%"><feGaussianBlur stdDeviation="0.8"/></filter></defs>'
             % (layer, "0.9" if layer == "floor" else "0.7", layer))
    inner += f'<g filter="url(#rpb-{layer})">' + "".join(out) + "</g>"
    if layer == "surface" and strokes:
        s_ = []
        for st in strokes:
            s_.append(f'<path d="{st["d"]}" fill="none" stroke="{st["col"]}" stroke-width="{st["w"]:.1f}" opacity="{st["op"]:.2f}" stroke-linecap="round"/>')
            s_.append(f'<path d="{st["d"]}" fill="none" stroke="#fffbe0" stroke-width="{st["w"] * 0.4:.1f}" opacity="{st["op"] * 0.8:.2f}" stroke-linecap="round"/>')
        inner += f'<g filter="url(#rps-{layer})">' + "".join(s_) + "</g>"
    return grp(mode, f"ripples-{layer}", inner)


def surface_strokes(w=1080, h=1440, seed=9, sun=(170, 70)):
    """Bright arcs of the surface caustics, as data: [{d, w, op, col}]. The colour pass draws them over the koi; the id
    pass draws the same paths in the water id (see ripple_cut) so the ASCII renderer shows water glyphs there."""
    rnd = random.Random(seed)
    sp = 70
    res = []
    for gy in range(-1, int(h / sp) + 2):
        for gx in range(-1, int(w / sp) + 2):
            cx = gx * sp + (gy % 2) * sp * 0.5 + (rnd.random() - 0.5) * sp * 0.5
            cy = gy * sp * 0.9 + (rnd.random() - 0.5) * sp * 0.5
            near = _near(cx, cy, sun)
            blob = _blob(cx, cy, sp * (0.42 + rnd.random() * 0.2), rnd, 0.07, 10)
            if rnd.random() > 0.9:
                continue
            i0 = int(rnd.random() * 10)
            cnt = 3 + int(rnd.random() * 2)
            pts = [blob[(i0 + k) % 10] for k in range(cnt)]
            res.append(dict(d=smooth(pts, closed=False), w=1.8 + rnd.random() * 2.0 + near * 1.0,
                            op=0.30 + near * 0.3 + rnd.random() * 0.2, col=mix("#c8f4e0", "#fff2a0", near * 1.5)))
    return res


def ripple_cut(strokes, depth, glint_cuts=(), mode="ids"):
    """Id pass: the water id drawn along the bright strokes (width grows with koi depth) and on the big glints."""
    out = []
    for st in strokes:
        cw = st["w"] * (1.1 + 2.4 * depth) + 4.0
        out.append(f'<path d="{st["d"]}" fill="none" stroke="rgb(0,0,0)" stroke-width="{cw:.1f}" stroke-linecap="round"/>')
    for (x, y, s) in glint_cuts:
        out.append(f'<circle cx="{f(x)}" cy="{f(y)}" r="{f(s * 0.9)}" fill="rgb(0,0,0)"/>')
    return f'<g id="ripple-cut">{"".join(out)}</g>'


def sun_glare(w=1080, h=1440, sx=170, sy=60, mode="color"):
    """Bright golden reflection region at the top left, with a streak running down the left side."""
    if mode != "color":
        return grp(mode, "glare", "")
    inner = (
        '<defs>'
        f'<radialGradient id="g1" gradientUnits="userSpaceOnUse" cx="{sx}" cy="{sy}" r="640">'
        '<stop offset="0" stop-color="#fff08a" stop-opacity="0.95"/><stop offset="0.25" stop-color="#ffe35a" stop-opacity="0.7"/>'
        '<stop offset="0.6" stop-color="#e9c63c" stop-opacity="0.22"/><stop offset="1" stop-color="#e9c63c" stop-opacity="0"/></radialGradient>'
        f'<radialGradient id="g2" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" gradientTransform="translate({sx+70},{sy+520}) rotate(-6) scale(190,560)">'
        '<stop offset="0" stop-color="#ffe666" stop-opacity="0.38"/><stop offset="1" stop-color="#ffe666" stop-opacity="0"/></radialGradient>'
        '</defs>'
        f'<rect width="{w}" height="{h}" fill="url(#g1)"/>'
        f'<rect width="{w}" height="{h}" fill="url(#g2)"/>'
    )
    return grp(mode, "glare", inner)


def bokeh(w=1080, h=1440, seed=5, n=34, sun=(170, 70), mode="color"):
    """Soft golden discs in the glare region (out-of-focus sparkles), some with a brighter rim."""
    if mode != "color":
        return grp(mode, "bokeh", "")
    rnd = random.Random(seed)
    out = ['<defs><filter id="bk1" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2.2"/></filter>'
           '<filter id="bk2" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="0.9"/></filter></defs>']
    for i in range(n):
        a = rnd.random() * 6.283
        d = (rnd.random() ** 1.3) * 560
        x = sun[0] + 60 + math.cos(a) * d * 0.85
        y = sun[1] + 140 + math.sin(a) * d
        if x < -20 or y < -20 or x > w * 0.7:
            continue
        near = _near(x, y, sun)
        r = 7 + rnd.random() ** 1.8 * 34
        op = 0.10 + near * 0.28 * rnd.random()
        col = mix("#fff3a0", "#ffe05a", rnd.random())
        if rnd.random() < 0.4:
            out.append(f'<circle cx="{f(x)}" cy="{f(y)}" r="{f(r)}" fill="{col}" opacity="{op:.2f}" filter="url(#bk1)"/>'
                       f'<circle cx="{f(x)}" cy="{f(y)}" r="{f(r)}" fill="none" stroke="#fff8c8" stroke-width="1.4" opacity="{op * 1.3:.2f}" filter="url(#bk2)"/>')
        else:
            out.append(f'<circle cx="{f(x)}" cy="{f(y)}" r="{f(r)}" fill="{col}" opacity="{op:.2f}" filter="url(#bk1)"/>')
    return grp(mode, "bokeh", "".join(out))


def glint_list(w=1080, h=1440, seed=3, n=70, sun=(170, 70)):
    rnd = random.Random(seed)
    res = []
    for i in range(n):
        if rnd.random() < 0.72:
            t = rnd.random()
            x = sun[0] + 40 + t * 170 + (rnd.random() - 0.5) * 300
            y = 120 + t * 900 + (rnd.random() - 0.5) * 200
        else:
            x, y = rnd.random() * w, rnd.random() * h * 0.8
        res.append((x, y, 3 + rnd.random() ** 2.2 * 16, rnd.random() * 30 - 15))
    return res


def glints(w=1080, h=1440, seed=3, n=70, sun=(170, 70), mode="color"):
    """Four-point sparkles, mostly along the sun streak on the left."""
    if mode != "color":
        return grp(mode, "glints", "")
    out = ['<defs><radialGradient id="gl"><stop offset="0" stop-color="#fffbe0" stop-opacity="0.9"/>'
           '<stop offset="1" stop-color="#ffe680" stop-opacity="0"/></radialGradient></defs>']
    for (x, y, s, rot) in glint_list(w, h, seed, n, sun):
        out.append(
            f'<g transform="translate({f(x)},{f(y)}) rotate({f(rot)})">'
            f'<circle r="{f(s*1.2)}" fill="url(#gl)"/>'
            f'<path d="M0,{f(-s)} L{f(s*.13)},{f(-s*.13)} L{f(s)},0 L{f(s*.13)},{f(s*.13)} L0,{f(s)} L{f(-s*.13)},{f(s*.13)} L{f(-s)},0 L{f(-s*.13)},{f(-s*.13)}Z" fill="#fffbe6"/>'
            '</g>')
    return grp(mode, "glints", "".join(out))


# ------------------------------------------------------------------ lily pad

PAD_COLORS = {
    "lime": ("#c8d65a", "#8fb23c", "#5e8f2c"),
    "green": ("#9ec24c", "#6b9a34", "#42742a"),
    "dark": ("#76a53e", "#4d8030", "#2f5f26"),
    "gold": ("#e4e06a", "#b9c446", "#7c9a30"),
}


def lily_pad(cx, cy, r, rot=0, color="green", seed=1, curl=0.0, notch=None, veins=11, mode="color", uid="p", shadow=True,
             fold=None, sun=(-1.0, -1.0)):
    """Cupped round pad: scalloped edge, narrow notch (none on the smallest), lit rim on the sun side, darker interior on
    the far side, optionally a curled-up flap showing the pale underside. mode 'height': a shallow cup with a raised rim."""
    rnd = random.Random(seed)
    if notch is None:
        notch = 0.03 if r >= 50 else (0.018 if r >= 32 else 0.0)
    if fold is None:
        fold = curl >= 0.6
    a0 = notch * math.pi
    ph = rnd.random() * 6.28
    ph2 = rnd.random() * 6.28
    k = 3 + int(rnd.random() * 3)
    ns = int(10 + r / 12)
    amp = 0.022 if r >= 40 else 0.013
    noise = [(rnd.random() - 0.5) * 0.012 for _ in range(130)]

    def rad(a):
        return r * (1 + curl * 0.07 * math.sin(a * k + ph) + amp * math.sin(a * ns + ph2) + noise[int(a / 6.2832 * 120) % 130])

    n = 120
    pts = [(0.0, 0.0)]
    for i in range(n + 1):
        a = a0 + (2 * math.pi - 2 * a0) * i / n
        rr = rad(a)
        pts.append((math.cos(a) * rr, math.sin(a) * rr * (1 - 0.06 * curl)))
    d = poly(pts)
    c_hi, c_mid, c_lo = PAD_COLORS[color]
    tf = f"translate({f(cx)},{f(cy)}) rotate({f(rot)})"
    # sun direction in the pad's own frame
    ca, sa = math.cos(math.radians(-rot)), math.sin(math.radians(-rot))
    m_ = math.hypot(*sun)
    sx_, sy_ = (sun[0] * ca - sun[1] * sa) / m_, (sun[0] * sa + sun[1] * ca) / m_
    sun_a = math.atan2(sy_, sx_)
    # flap
    flap = None
    if fold:
        aF = 1.3 + rnd.random() * 3.6
        wF = 0.42 + rnd.random() * 0.12
        outer = [(math.cos(a) * rad(a) * 0.985, math.sin(a) * rad(a) * 0.985) for a in [aF - wF + 2 * wF * i / 16 for i in range(17)]]
        inner_ = [(math.cos(a) * (0.58 + 0.07 * math.cos((a - aF) * 3.4)) * r, math.sin(a) * (0.58 + 0.07 * math.cos((a - aF) * 3.4)) * r)
                  for a in [aF + wF - 2 * wF * i / 16 for i in range(17)]]
        flap = (outer, inner_, aF)

    if mode == "height":
        gr = lambda hpx: int(round(hpx / HEIGHT_PX_PER_LEVEL))
        stops = [(0.0, 0.07), (0.6, 0.085), (0.82, 0.12), (0.91, 0.19), (0.955, 0.175), (1.0, 0.04)]
        sh = "".join(f'<stop offset="{o / 1.04:.3f}" stop-color="rgb({gr(hh * r)},{gr(hh * r)},{gr(hh * r)})"/>' for o, hh in stops)
        inner = (f'<defs><radialGradient id="ph-{uid}" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="{f(r * 1.04)}">{sh}</radialGradient></defs>'
                 f'<path d="{d}" fill="url(#ph-{uid})"/>')
        if flap:
            fg = gr(0.26 * r)
            inner += f'<path d="{poly(flap[0] + flap[1])}" fill="rgb({fg},{fg},{fg})"/>'
        return grp(mode, f"pad-{uid}", inner, transform=tf)

    inner = ""
    if mode == "color":
        cdark = mix(c_lo, "#1c3a18", 0.45)
        inner += (f'<defs><radialGradient id="pg-{uid}" gradientUnits="userSpaceOnUse" cx="{f(-sx_ * 0.26 * r)}" cy="{f(-sy_ * 0.26 * r)}" r="{f(r * 1.05)}">'
                  f'<stop offset="0" stop-color="{mix(c_mid, cdark, 0.7)}"/><stop offset="0.5" stop-color="{c_mid}"/>'
                  f'<stop offset="1" stop-color="{c_hi}"/></radialGradient>'
                  f'<clipPath id="pc-{uid}"><path d="{d}"/></clipPath>'
                  f'<filter id="pb-{uid}" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="{f(max(1.2, r * 0.035))}"/></filter>'
                  f'<filter id="ps-{uid}" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="{f(max(2, r * 0.06))}"/></filter></defs>')
        if shadow:
            inner += (f'<path d="{d}" transform="translate({f(r * 0.1)},{f(r * 0.13)})" fill="#03262b" opacity="0.42" filter="url(#ps-{uid})"/>')
    inner += el(mode, "path", f'd="{d}"', ID_PAD, fill=f"url(#pg-{uid})", stroke=mix(c_lo, "#173a18", 0.5), sw=max(1, r * 0.018))
    if mode == "color":
        m = veins
        wedges = []
        for j in range(m):
            if j % 2:
                aa = a0 + (2 * math.pi - 2 * a0) * j / m
                ab = a0 + (2 * math.pi - 2 * a0) * (j + 1) / m
                wedges.append(f'M0,0L{f(math.cos(aa)*r)},{f(math.sin(aa)*r)}L{f(math.cos((aa+ab)/2)*r)},{f(math.sin((aa+ab)/2)*r)}L{f(math.cos(ab)*r)},{f(math.sin(ab)*r)}Z')
        vs = []
        for j in range(m + 1):
            a = a0 + (2 * math.pi - 2 * a0) * j / m
            vs.append(f'M0,0L{f(math.cos(a)*r*0.97)},{f(math.sin(a)*r*0.97)}')
        far = sun_a + math.pi
        cup = [
            f'<path d="{"".join(wedges)}" fill="{c_lo}" opacity="0.2"/>',
            f'<path d="{"".join(vs)}" stroke="{c_lo}" stroke-width="{f(max(0.8, r*0.012))}" opacity="0.45" fill="none"/>',
            # interior shade on the side away from the sun (the cup wall in shadow)
            f'<path d="M{f(math.cos(far-1.0)*r*0.74)},{f(math.sin(far-1.0)*r*0.74)}A{f(r*0.74)},{f(r*0.74)} 0 0 1 {f(math.cos(far+1.0)*r*0.74)},{f(math.sin(far+1.0)*r*0.74)}" '
            f'fill="none" stroke="{cdark}" stroke-width="{f(r*0.3)}" opacity="0.34" stroke-linecap="round" filter="url(#pb-{uid})"/>',
            # lit rim on the sun side
            f'<path d="M{f(math.cos(sun_a-1.2)*r*0.95)},{f(math.sin(sun_a-1.2)*r*0.95)}A{f(r*0.95)},{f(r*0.95)} 0 0 1 {f(math.cos(sun_a+1.2)*r*0.95)},{f(math.sin(sun_a+1.2)*r*0.95)}" '
            f'fill="none" stroke="#eef6a0" stroke-width="{f(max(2, r*0.11))}" opacity="{0.34 + 0.18 * curl:.2f}" stroke-linecap="round" filter="url(#pb-{uid})"/>',
            f'<path d="M{f(math.cos(sun_a-0.95)*r*0.985)},{f(math.sin(sun_a-0.95)*r*0.985)}A{f(r*0.985)},{f(r*0.985)} 0 0 1 {f(math.cos(sun_a+0.95)*r*0.985)},{f(math.sin(sun_a+0.95)*r*0.985)}" '
            f'fill="none" stroke="#fbfdc8" stroke-width="{f(max(1.2, r*0.03))}" opacity="0.6" stroke-linecap="round"/>',
            # dark rim on the far side
            f'<path d="M{f(math.cos(far-0.9)*r*0.985)},{f(math.sin(far-0.9)*r*0.985)}A{f(r*0.985)},{f(r*0.985)} 0 0 1 {f(math.cos(far+0.9)*r*0.985)},{f(math.sin(far+0.9)*r*0.985)}" '
            f'fill="none" stroke="{cdark}" stroke-width="{f(max(1.2, r*0.04))}" opacity="0.4" stroke-linecap="round"/>',
        ]
        inner += f'<g clip-path="url(#pc-{uid})">{"".join(cup)}</g>'
        if flap:
            outer, inner_, aF = flap
            cr = smooth(inner_[::-1], closed=False)
            inner += (f'<defs><radialGradient id="pf-{uid}" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="{f(r)}">'
                      f'<stop offset="0.55" stop-color="#b7c85a"/><stop offset="1" stop-color="#e8f19a"/></radialGradient></defs>'
                      f'<path d="{cr}" fill="none" stroke="#173a18" stroke-width="{f(max(2, r*0.05))}" opacity="0.4" filter="url(#pb-{uid})" transform="translate({f(-sx_*r*0.04)},{f(-sy_*r*0.04)})"/>'
                      f'<path d="{poly(outer + inner_)}" fill="url(#pf-{uid})" stroke="{mix(c_lo, "#173a18", 0.5)}" stroke-width="{f(max(1, r*0.016))}"/>'
                      f'<path d="{cr}" fill="none" stroke="#4c7a22" stroke-width="{f(max(1.2, r*0.022))}" opacity="0.8"/>')
        inner += f'<circle r="{f(max(1.5, r*0.035))}" fill="#e9dd62" opacity="0.8"/>'
    return grp(mode, f"pad-{uid}", inner, transform=tf)


# ------------------------------------------------------------------ lotus

def _petal(L, W, tip=0.0):
    return (f"M0,0C{f(W*.95)},{f(-L*.25)} {f(W*.75)},{f(-L*.85)} {f(tip)},{f(-L)}"
            f"C{f(-W*.75)},{f(-L*.85)} {f(-W*.95)},{f(-L*.25)} 0,0Z")


def _half_petal(L, W, tip=0.0):
    return f"M0,0C{f(W*.95)},{f(-L*.25)} {f(W*.75)},{f(-L*.85)} {f(tip)},{f(-L)}Z"


def lotus(cx, cy, r, rot=0, seed=1, bud=False, mode="color", uid="l", sun=(-1.0, -1.0)):
    """Pink lotus seen from above (flower) or a closed bud on a stem. Petals: dark at the base, light at the tip, a soft
    shadow where a petal lies over the ring below. mode 'height': curved domes, the rings rising toward the centre."""
    rnd = random.Random(seed)
    tf = f"translate({f(cx)},{f(cy)}) rotate({f(rot)})"
    inner = ""
    ca, sa = math.cos(math.radians(-rot)), math.sin(math.radians(-rot))
    m_ = math.hypot(*sun)
    lcx, lcy = (sun[0] * ca - sun[1] * sa) / m_, (sun[0] * sa + sun[1] * ca) / m_     # toward the sun, local frame
    gr = lambda hpx: int(round(max(0.0, hpx) / HEIGHT_PX_PER_LEVEL))
    if mode == "color":
        inner += (f'<defs><linearGradient id="lp-{uid}" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#df6b93"/>'
                  '<stop offset="0.38" stop-color="#f4aac2"/><stop offset="1" stop-color="#fde9ee"/></linearGradient>'
                  f'<linearGradient id="lq-{uid}" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#d95d88"/>'
                  '<stop offset="0.42" stop-color="#f19cb8"/><stop offset="1" stop-color="#fbd6e0"/></linearGradient>'
                  f'<radialGradient id="lc-{uid}" cx="0.4" cy="0.4" r="0.7"><stop offset="0" stop-color="#f3e05a"/><stop offset="1" stop-color="#c99a1c"/></radialGradient>'
                  f'<filter id="ls-{uid}" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="{f(max(2, r*0.07))}"/></filter>'
                  f'<filter id="lo-{uid}" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="{f(max(1.2, r*0.03))}"/></filter></defs>')
    if bud:
        H = r * 2.0
        body = f"M0,0C{f(r*.62)},{f(-H*.18)} {f(r*.55)},{f(-H*.7)} 0,{f(-H)}C{f(-r*.55)},{f(-H*.7)} {f(-r*.62)},{f(-H*.18)} 0,0Z"
        if mode == "height":
            for k in range(7):
                sx = 1 - k / 7
                inner += (f'<path d="{body}" transform="scale({sx:.3f},{0.86 + 0.14 * sx:.3f})" '
                          f'fill="rgb({gr(0.08 * r + 0.42 * r * (1 - sx * sx))},{gr(0.08 * r + 0.42 * r * (1 - sx * sx))},{gr(0.08 * r + 0.42 * r * (1 - sx * sx))})"/>')
            return grp(mode, f"lotus-{uid}", inner, transform=tf)
        if mode == "color":
            inner += (f'<path d="M0,0L{f(-r*0.1)},{f(H*0.9)}" stroke="#4f7d34" stroke-width="{f(max(2, r*0.14))}" fill="none" opacity="0.9"/>'
                      f'<path d="{body}" transform="translate({f(r*.15)},{f(r*.2)})" fill="#03262b" opacity="0.35" filter="url(#ls-{uid})"/>')
        inner += el(mode, "path", f'd="{body}"', ID_LOTUS, fill=f"url(#lq-{uid})", stroke="#c4587c", sw=max(1, r * 0.03))
        if mode == "color":
            side = 1 if lcx < 0 else -1          # shade the half facing away from the sun
            inner += (f'<path d="M0,0C{f(side*r*.62)},{f(-H*.18)} {f(side*r*.55)},{f(-H*.7)} 0,{f(-H)}Z" fill="#b94a74" opacity="0.28"/>'
                      f'<path d="M0,0C{f(r*.3)},{f(-H*.3)} {f(r*.18)},{f(-H*.7)} 0,{f(-H)}" fill="none" stroke="#d8708f" stroke-width="{f(r*0.04)}" opacity="0.6"/>'
                      f'<path d="M0,0C{f(-r*.4)},{f(-H*.25)} {f(-r*.4)},{f(-H*.6)} {f(-r*.05)},{f(-H*.85)}" fill="none" stroke="#fde3ea" stroke-width="{f(r*0.05)}" opacity="0.5"/>'
                      f'<path d="M{f(-r*.5)},{f(-H*.05)}Q0,{f(H*.15)} {f(r*.5)},{f(-H*.05)}Q0,{f(-H*.12)} {f(-r*.5)},{f(-H*.05)}Z" fill="#6f9a3e"/>')
        return grp(mode, f"lotus-{uid}", inner, transform=tf)
    rings = [(r, 0.30, 8, 0.0), (r * 0.8, 0.30, 7, 0.5), (r * 0.6, 0.30, 6, 0.25), (r * 0.4, 0.3, 5, 0.6)]
    ring_base = [0.05, 0.12, 0.20, 0.28]
    if mode == "color":
        sh = "".join(f'<path d="{_petal(r,r*0.34)}" transform="rotate({i*45})" />' for i in range(8))
        inner += f'<g transform="translate({f(r*.12)},{f(r*.16)})" fill="#03262b" opacity="0.32" filter="url(#ls-{uid})">{sh}</g>'
    for ri, (L, wf, nn, off) in enumerate(rings):
        plist = []
        for i in range(nn):
            a = (360.0 / nn) * (i + off) + (rnd.random() - 0.5) * 10
            Ll = L * (0.93 + rnd.random() * 0.14)
            plist.append((a, Ll, (rnd.random() - 0.5) * Ll * 0.08))
        if mode == "color" and ri > 0:      # soft shadow of this ring on the ring below
            ox, oy = -lcx * r * 0.035, -lcy * r * 0.035
            shd = "".join(f'<path d="{_petal(Ll, Ll*0.36, tip)}" transform="rotate({f(a)})"/>' for a, Ll, tip in plist)
            inner += f'<g transform="translate({f(ox)},{f(oy)})" fill="#a23a63" opacity="0.38" filter="url(#lo-{uid})">{shd}</g>'
        for (a, Ll, tip) in plist:
            if mode == "height":
                Hs = 0.19 * Ll
                for k in range(5):
                    sx = 1 - k / 5
                    g = gr(ring_base[ri] * r + Hs * (1 - sx * sx))
                    inner += (f'<path d="{_petal(Ll, Ll*0.36, tip)}" transform="rotate({f(a)}) scale({sx:.3f},{0.80 + 0.2 * sx:.3f})" '
                              f'fill="rgb({g},{g},{g})"/>')
                continue
            ptf = f'transform="rotate({f(a)})"'
            inner += el(mode, "path", f'd="{_petal(Ll, Ll*0.36, tip)}" {ptf}', ID_LOTUS,
                        fill=f"url(#lp-{uid})" if ri % 2 == 0 else f"url(#lq-{uid})", stroke="#cc6585", sw=max(0.8, r * 0.012), op=1)
            if mode == "color":
                # the half of the petal facing away from the sun is shaded
                th = math.radians(a)
                side = 1 if (-math.cos(th) * lcy * 0 + math.cos(th) * lcx + math.sin(th) * lcy) < 0 else -1
                inner += f'<path d="{_half_petal(Ll, Ll*0.36, tip)}" transform="rotate({f(a)}) scale({side},1)" fill="#b94a74" opacity="0.16"/>'
                inner += (f'<path d="M0,0Q0,{f(-Ll*.45)} 0,{f(-Ll*.8)}" transform="rotate({f(a)})" stroke="#e589a6" stroke-width="{f(max(0.7, r*0.01))}" fill="none" opacity="0.55"/>')
    if mode == "height":
        for k in range(4):
            g = gr(0.30 * r + 0.06 * r * k)
            inner += f'<circle r="{f(r * 0.17 * (1 - k / 4))}" fill="rgb({g},{g},{g})"/>'
        return grp(mode, f"lotus-{uid}", inner, transform=tf)
    if mode == "color":
        inner += f'<circle r="{f(r*0.27)}" fill="#b6416d" opacity="0.38" filter="url(#ls-{uid})"/>'
    inner += el(mode, "path", f'd="M{f(r*0.17)},0A{f(r*0.17)},{f(r*0.17)} 0 1 1 {f(-r*0.17)},0A{f(r*0.17)},{f(r*0.17)} 0 1 1 {f(r*0.17)},0Z"', ID_LOTUS,
                fill=f"url(#lc-{uid})", stroke="#a8791a", sw=max(0.8, r * 0.012))
    if mode == "color":
        for i in range(14):
            a = i * 0.4488 + rnd.random() * 0.2
            rr = r * (0.2 + rnd.random() * 0.06)
            inner += f'<circle cx="{f(math.cos(a)*rr)}" cy="{f(math.sin(a)*rr)}" r="{f(max(1, r*0.022))}" fill="#e9a72a"/>'
        for i in range(7):
            a = i * 0.9
            inner += f'<circle cx="{f(math.cos(a)*r*0.08)}" cy="{f(math.sin(a)*r*0.08)}" r="{f(max(0.8, r*0.016))}" fill="#a8791a" opacity="0.8"/>'
    return grp(mode, f"lotus-{uid}", inner, transform=tf)


# ------------------------------------------------------------------ koi

PATTERNS = {
    # base, highlight, shade, fin, line, patch (or None)
    "gold": dict(base="#f2a312", hi="#ffd04a", lo="#b45a08", fin="#f8c040", line="#8a4a08", patch=None),
    "orange": dict(base="#ec5e14", hi="#fb8f45", lo="#a83208", fin="#f48a44", line="#7a2a08", patch=None),
    "kohaku": dict(base="#f3eee4", hi="#ffffff", lo="#c4c0b8", fin="#f6f0e6", line="#8a7e70", patch="#e0402a"),
    "pale": dict(base="#efe0b0", hi="#fff6d6", lo="#c2ae78", fin="#f3e8c4", line="#8a7a50", patch=None),
    "ink": dict(base="#4b4f56", hi="#9aa1aa", lo="#24272c", fin="#6d737b", line="#16181b", patch=None),     # a dark grey koi
}


def koi(cx, cy, length, angle=0.0, pattern="gold", bend=0.5, seed=1, mode="color", uid="k1", light=(-1.0, -1.0), phase=0.0):
    """Top-view koi, head up in its own frame, rotated by `angle` degrees clockwise about (cx,cy).
    bend: S-curve of the body (-1..1, 0 = straight) used later to swim.
    phase: travelling-wave phase in radians (0 = the still pose); the tail curl follows the wave. Returns one <g id="koi-<uid>">."""
    L = float(length)
    C = PATTERNS[pattern]
    rnd = random.Random(seed)
    A = bend * 0.12 * L
    tailb = bend * math.sin(2 * math.pi * 0.85 * 0.76 - phase) / math.sin(2 * math.pi * 0.85 * 0.76)   # tail curl follows the wave (phase 0: bend)

    def P(s):
        return (A * math.sin(2 * math.pi * 0.85 * s - phase) * (0.3 + 0.7 * s), -L / 2 + s * L)

    def T(s):
        a, b = P(max(0, s - 0.004)), P(min(1, s + 0.004))
        dx, dy = b[0] - a[0], b[1] - a[1]
        m = math.hypot(dx, dy)
        return (dx / m, dy / m)

    def F(s, u, v):
        p, t = P(s), T(s)
        n = (-t[1], t[0])
        return (p[0] + t[0] * u * L + n[0] * v * L, p[1] + t[1] * u * L + n[1] * v * L)

    ctrl = [(0, 0), (0.012, 0.30), (0.05, 0.55), (0.12, 0.74), (0.25, 1.0), (0.4, 0.95), (0.55, 0.72), (0.7, 0.42), (0.78, 0.22), (0.9, 0.16)]
    sg = np.linspace(0, 0.9, 451)
    wg = np.interp(sg, [c[0] for c in ctrl], [c[1] for c in ctrl])
    ker = np.ones(21) / 21
    wg = np.convolve(np.pad(wg, 10, mode="edge"), ker, mode="valid")
    WMAX = 0.15

    def W(s):
        return float(np.interp(s, sg, wg)) * WMAX

    ss = [0, 0.006, 0.015, 0.03, 0.05, 0.08, 0.115, 0.15, 0.2, 0.25, 0.3, 0.36, 0.42, 0.48, 0.54, 0.6, 0.66, 0.72, 0.78, 0.83]
    left = [F(s, 0, W(s)) for s in ss]
    right = [F(s, 0, -W(s)) for s in ss]
    body_pts = left + right[::-1][:-1]
    body_d = smooth(body_pts[:-0] if False else body_pts)
    sil = mode != "color"
    inner = ""
    col = lambda c: c

    def lobe(pairs, sign, tail=False):
        out = []
        for (u, v) in pairs:
            out.append((u, sign * v))
        return out

    # ---- tail fin
    s0 = 0.74
    tp = [(-0.02, 0.028), (0.05, 0.075), (0.13, 0.15), (0.25, 0.21), (0.235, 0.14), (0.2, 0.075), (0.17, 0.025)]
    tail_pts = [(u, v) for u, v in tp] + [(0.16, 0.0)] + [(u, -v) for u, v in tp[::-1]]
    tail_world = []
    for u, v in tail_pts:
        v2 = v + tailb * 2.2 * max(0, u) ** 2
        tail_world.append(F(s0, u, v2))
    tail_d = smooth(tail_world)
    # ---- fins
    def fin(s, pts):
        res = []
        for sign in (1, -1):
            w = [F(s, u, sign * v) for u, v in pts]
            res.append(w)
        return res

    pect_pts = [(-0.02, 0.12), (0.0, 0.2), (0.05, 0.27), (0.13, 0.32), (0.24, 0.34), (0.26, 0.29), (0.22, 0.22), (0.16, 0.16), (0.09, 0.115)]
    pelv_pts = [(0.0, 0.1), (0.02, 0.15), (0.07, 0.21), (0.12, 0.23), (0.11, 0.17), (0.08, 0.12), (0.04, 0.09)]
    fins = [(0.2, pect_pts, 0.40), (0.55, pelv_pts, 0.26)]
    fin_d = []
    for s, pts, ln in fins:
        for w in fin(s, pts):
            fin_d.append((smooth(w), w, s))

    uidk = f"{uid}"
    line = mix(C["line"], C["lo"], 0.3)
    sw = max(0.8, L * 0.0022)
    tf_koi = f"translate({f(cx)},{f(cy)}) rotate({f(angle)})"

    if mode not in ("color", "height"):          # ids / shadow: flat silhouettes
        inner = el(mode, "path", f'd="{tail_d}"', ID_KOI, fill="x")
        for d, w, s in fin_d:
            inner += el(mode, "path", f'd="{d}"', ID_KOI, fill="x")
        inner += el(mode, "path", f'd="{body_d}"', ID_KOI, fill="x")
        return grp(mode, f"koi-{uid}", inner, transform=tf_koi)

    # ---- height field: body = distance-from-edge dome (constant edge slope), fins low and flat
    if mode == "height":
        fin_g = 0.007 * L / HEIGHT_PX_PER_LEVEL
        spine_g = 0.13 * L / HEIGHT_PX_PER_LEVEL
        gr = lambda g: f"rgb({int(round(g))},{int(round(g))},{int(round(g))})"
        inner = f'<path d="{tail_d}" fill="{gr(fin_g)}"/>'
        for d, w, s in fin_d:
            inner += f'<path d="{d}" fill="{gr(fin_g)}"/>'
        wmax = WMAX * L
        bs = np.linspace(0.0, 0.83, 70)

        def wh(s):                                  # body half-width for the height field: tapers into the tail root
            t = max(0.0, min(1.0, (s - 0.70) / 0.13))
            return W(s) * (1 - 0.8 * t * t * (3 - 2 * t))

        NL = 64
        for k in range(NL):
            d_in = wmax * k / NL * 0.98
            g = fin_g + (spine_g - fin_g) * (1 - (1 - k / NL) ** 2) if k else fin_g
            lft, rgt = [], []
            for s in bs:
                wv = wh(s) * L - d_in
                if wv > 0.4:
                    lft.append(F(s, 0, wv / L)); rgt.append(F(s, 0, -wv / L))
            if len(lft) > 2:
                inner += f'<path d="{poly(lft + rgt[::-1])}" fill="{gr(g)}"/>'
        return grp(mode, f"koi-{uid}", inner, transform=tf_koi)

    # ---- colour -------------------------------------------------------------------------------------------------
    ang = math.radians(angle)
    lx, ly = light
    m = math.hypot(lx, ly)
    lx, ly = lx / m, ly / m
    c_, s_ = math.cos(-ang), math.sin(-ang)
    ldx, ldy = lx * c_ - ly * s_, lx * s_ + ly * c_            # direction toward the sun, in the koi's frame
    t4 = T(0.4)
    sd = max(-1.0, min(1.0, ldx * (-t4[1]) + ldy * t4[0]))     # which flank faces the sun (+: the +v side)
    hi_c, base_c, lo_c = C["hi"], C["base"], C["lo"]
    kb = max(1.0, L * 0.012)

    def lit(u):                                                 # shading of a body cross-section at lateral u in [-1, 1]
        i = 0.9 * (1 - u * u) + 0.6 * sd * u
        return max(0.0, min(1.0, (i + 0.05) / 1.1))

    def tone(i):
        return mix(lo_c, base_c, i / 0.5) if i < 0.5 else mix(base_c, hi_c, (i - 0.5) / 0.5)

    bs = np.linspace(0.0, 0.83, 44)
    us = np.linspace(-1.15, 1.15, 19)
    bands, dark, light_ = [], [], []
    for a, b in zip(us[:-1], us[1:]):
        lft = [F(s, 0, W(s) * (b + 0.02)) for s in bs]
        rgt = [F(s, 0, W(s) * (a - 0.02)) for s in bs]
        pd_ = poly(lft + rgt[::-1])
        i = lit((a + b) / 2)
        bands.append(f'<path d="{pd_}" fill="{tone(i)}"/>')
        dark.append(f'<path d="{pd_}" fill="#1a0c10" opacity="{max(0.0, 0.6 - i) * 0.7:.3f}"/>')
        light_.append(f'<path d="{pd_}" fill="#fff6dc" opacity="{max(0.0, i - 0.62) * 0.5:.3f}"/>')

    # fins: gradient opacity (denser at the root, clear toward the tip) so the water shows through
    defs = (f'<linearGradient id="kg-{uidk}" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="{lo_c}"/>'
            f'<stop offset="1" stop-color="{hi_c}"/></linearGradient>'
            f'<clipPath id="kc-{uidk}"><path d="{body_d}"/></clipPath>'
            f'<filter id="kz-{uidk}" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="{f(kb)}"/></filter>'
            f'<filter id="ko-{uidk}" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="{f(L * 0.014)}"/></filter>'
            f'<filter id="ksm-{uidk}" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="{f(L * 0.006)}"/></filter>')

    def fin_grad(gid, p0, p1):
        return (f'<linearGradient id="{gid}" gradientUnits="userSpaceOnUse" x1="{f(p0[0])}" y1="{f(p0[1])}" x2="{f(p1[0])}" y2="{f(p1[1])}">'
                f'<stop offset="0" stop-color="{mix(C["fin"], lo_c, 0.45)}" stop-opacity="0.95"/>'
                f'<stop offset="0.45" stop-color="{C["fin"]}" stop-opacity="0.72"/>'
                f'<stop offset="1" stop-color="{mix(C["fin"], "#ffffff", 0.35)}" stop-opacity="0.34"/></linearGradient>')

    inner = f"<defs>{defs}"
    inner += fin_grad(f"kt-{uidk}", F(s0, 0, 0), F(s0, 0.25, tailb * 2.2 * 0.0625))
    for i, (d, w, s) in enumerate(fin_d):
        inner += fin_grad(f"kf{i}-{uidk}", w[0], w[4])
    inner += "</defs>"
    # tail
    inner += f'<path d="{tail_d}" fill="url(#kt-{uidk})" stroke="{line}" stroke-width="{f(sw)}" stroke-opacity="0.55"/>'
    rays = []
    for i in range(11):
        t = (i / 10 - 0.5) * 2
        p0 = F(s0, 0.0, t * 0.02)
        ue = 0.17 + 0.06 * abs(t)
        p1 = F(s0, ue, t * 0.19 + tailb * 2.2 * ue * ue)
        rays.append(f"M{f(p0[0])},{f(p0[1])}L{f(p1[0])},{f(p1[1])}")
    inner += f'<path d="{"".join(rays)}" stroke="{lo_c}" stroke-width="{f(sw * 1.2)}" opacity="0.38" fill="none"/>'
    # side fins
    for i, (d, w, s) in enumerate(fin_d):
        inner += f'<path d="{d}" fill="url(#kf{i}-{uidk})" stroke="{line}" stroke-width="{f(sw)}" stroke-opacity="0.5"/>'
        base = w[0]
        rays = "".join(f"M{f(base[0])},{f(base[1])}L{f(p[0])},{f(p[1])}" for p in w[2:-1])
        inner += f'<path d="{rays}" stroke="{lo_c}" stroke-width="{f(sw)}" opacity="0.32" fill="none"/>'
    # body: dark rim fill, shaded cross-body bands, pattern, scales, shade overlays, sheen
    inner += f'<path d="{body_d}" fill="{mix(lo_c, "#201008", 0.25)}"/>'
    det = [f'<g filter="url(#kz-{uidk})">{"".join(bands)}</g>']
    if C["patch"]:
        for i in range(5):
            s = 0.08 + rnd.random() * 0.62
            v = (rnd.random() - 0.5) * 0.1
            p = F(s, 0, v)
            rr = L * (0.06 + rnd.random() * 0.06)
            pts = []
            for k in range(8):
                a = k / 8 * 6.283
                q = rr * (0.75 + rnd.random() * 0.5)
                pts.append((p[0] + math.cos(a) * q * 1.2, p[1] + math.sin(a) * q))
            det.append(f'<path d="{smooth(pts)}" fill="{C["patch"]}" opacity="0.92" filter="url(#ksm-{uidk})"/>')
        p = F(0.04, 0, 0)
        det.append(f'<ellipse cx="{f(p[0])}" cy="{f(p[1] + L * 0.01)}" rx="{f(L * 0.06)}" ry="{f(L * 0.06)}" fill="{C["patch"]}" opacity="0.85" filter="url(#ksm-{uidk})"/>')
    # scales: small near head and tail, larger mid-body; darker on the flanks, a few bright ones
    arcs = [[], [], []]
    hiarcs, dots = [], []
    s = 0.10
    row = 0
    while s < 0.80:
        hs = 0.0155 + 0.0135 * math.sin(math.pi * (s - 0.07) / 0.76) ** 1.2
        ww = W(s)
        off = hs if row % 2 else 0
        j0 = int(ww / (2 * hs)) + 1
        for j in range(-j0, j0 + 1):
            v = j * 2 * hs + off
            q = abs(v) / max(ww, 1e-6)
            if q > 0.97:
                continue
            a = F(s, 0, v - hs)
            b = F(s, 0, v + hs)
            c2 = F(s, 1.25 * hs, v)
            seg = f"M{f(a[0])},{f(a[1])}Q{f(c2[0])},{f(c2[1])} {f(b[0])},{f(b[1])}"
            arcs[0 if q < 0.35 else (1 if q < 0.7 else 2)].append(seg)
            if q < 0.8 and rnd.random() < 0.30:
                a2 = F(s + 0.15 * hs, 0, v - hs * 0.7)
                b2 = F(s + 0.15 * hs, 0, v + hs * 0.7)
                c3 = F(s, 1.0 * hs, v)
                hiarcs.append(f"M{f(a2[0])},{f(a2[1])}Q{f(c3[0])},{f(c3[1])} {f(b2[0])},{f(b2[1])}")
            r_ = rnd.random()
            if r_ < 0.22:
                p = F(s + 0.45 * hs, 0, v)
                dots.append(f'<circle cx="{f(p[0])}" cy="{f(p[1])}" r="{f(L * hs * 0.55)}" fill="{hi_c}" opacity="{0.10 + rnd.random() * 0.16:.2f}"/>')
            elif r_ < 0.34 and q > 0.5:
                p = F(s + 0.45 * hs, 0, v)
                dots.append(f'<circle cx="{f(p[0])}" cy="{f(p[1])}" r="{f(L * hs * 0.55)}" fill="{lo_c}" opacity="{0.10 + rnd.random() * 0.14:.2f}"/>')
        s += hs * 0.92
        row += 1
    det.append("".join(dots))
    for seg, op in zip(arcs, (0.22, 0.36, 0.56)):
        det.append(f'<path d="{"".join(seg)}" fill="none" stroke="{C["line"]}" stroke-width="{f(max(0.7, L * 0.0026))}" opacity="{op}"/>')
    det.append(f'<path d="{"".join(hiarcs)}" fill="none" stroke="{mix(hi_c, "#ffffff", 0.5)}" stroke-width="{f(max(0.6, L * 0.002))}" opacity="0.35"/>')
    det.append(f'<g filter="url(#kz-{uidk})">{"".join(dark)}{"".join(light_)}</g>')
    # sheen: soft broad highlight and a thin bright line, along the sun-lit side of the back
    sp = [F(s, 0, sd * 0.30 * W(s)) for s in np.linspace(0.10, 0.76, 14)]
    det.append(f'<path d="{smooth(sp, closed=False)}" fill="none" stroke="{hi_c}" stroke-width="{f(L * 0.05)}" opacity="0.28" filter="url(#kz-{uidk})"/>')
    sp2 = [F(s, 0, sd * 0.36 * W(s)) for s in np.linspace(0.13, 0.62, 12)]
    det.append(f'<path d="{smooth(sp2, closed=False)}" fill="none" stroke="#fffbe6" stroke-width="{f(L * 0.014)}" opacity="0.5" stroke-linecap="round" filter="url(#ksm-{uidk})"/>')
    # occlusion where the fins meet the body
    for d, w, s in fin_d:
        side = 1 if (w[0][0] - P(s)[0]) * 0 + ((w[0][0] - P(s)[0]) >= 0) else -1
        pr = F(s + 0.035, 0, side * W(s) * 0.78)
        det.append(f'<ellipse cx="{f(pr[0])}" cy="{f(pr[1])}" rx="{f(L * 0.05)}" ry="{f(L * 0.085)}" fill="#1a0c10" opacity="0.34" filter="url(#ko-{uidk})"/>')
    # head: rounded highlight, darker snout
    hp = F(0.085, 0, sd * 0.02)
    det.append(f'<ellipse cx="{f(hp[0])}" cy="{f(hp[1])}" rx="{f(L * 0.045)}" ry="{f(L * 0.06)}" fill="{mix(hi_c, "#ffffff", 0.4)}" opacity="0.42" filter="url(#ko-{uidk})"/>')
    sn = F(0.0, 0, 0)
    det.append(f'<ellipse cx="{f(sn[0])}" cy="{f(sn[1] + L * 0.01)}" rx="{f(L * 0.04)}" ry="{f(L * 0.03)}" fill="#1a0c10" opacity="0.30" filter="url(#ko-{uidk})"/>')
    inner += f'<g clip-path="url(#kc-{uidk})">{"".join(det)}</g>'
    inner += f'<path d="{body_d}" fill="none" stroke="{line}" stroke-width="{f(sw * 1.3)}" stroke-opacity="0.85"/>'
    # dorsal fin: lens along the spine
    dpts = [(0.22, 0.0)] + [(0.26 + 0.46 * t, 0.032 * math.sin(math.pi * t) ** 0.8) for t in np.linspace(0.0, 1.0, 8)] + [(0.76, 0.0)]
    dl = [F(s, 0.0, v) for s, v in dpts[:-1]] + [F(0.76, 0, 0)] + [F(s, 0.0, -v * 0.6) for s, v in dpts[:-1][::-1]]
    inner += f'<path d="{smooth(dl)}" fill="{lo_c}" opacity="0.22" stroke="{line}" stroke-width="{f(sw)}" stroke-opacity="0.3"/>'
    # head: gill arc, eyes, barbels
    ga = [F(0.13 + 0.07 * (abs(v) / 0.12) ** 2, 0, v) for v in (-0.115, -0.06, 0.0, 0.06, 0.115)]
    inner += f'<path d="{smooth(ga, closed=False)}" fill="none" stroke="{C["line"]}" stroke-width="{f(sw * 1.1)}" opacity="0.55"/>'
    for sgn in (1, -1):
        e = F(0.075, 0, sgn * 0.083)
        inner += (f'<ellipse cx="{f(e[0])}" cy="{f(e[1])}" rx="{f(L * 0.011)}" ry="{f(L * 0.014)}" fill="#1a0e08"/>'
                  f'<circle cx="{f(e[0] + L * 0.004)}" cy="{f(e[1] - L * 0.006)}" r="{f(L * 0.0055)}" fill="#fff" opacity="0.85"/>')
        b0, b1 = F(0.012, 0, sgn * 0.03), F(-0.012, 0, sgn * 0.065)
        inner += f'<path d="M{f(b0[0])},{f(b0[1])}L{f(b1[0])},{f(b1[1])}" stroke="{C["line"]}" stroke-width="{f(sw)}" opacity="0.7"/>'
    return grp(mode, f"koi-{uid}", inner, transform=tf_koi)
