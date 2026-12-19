"""A person seen from the side, walking, standing or looking up: a drawn part (colour with alpha, object id, height) for
scenes where people cross a stage at eye level.

    import walker
    w = walker.Walker("student", px_per_m=183)                 # or "office"; or a dict of your own (see PEOPLE)
    L = w.layers(c=0.37, x=640, y=1170)                         # c = whole+fractional walking cycles since the start
    L["color"]   float RGBA (h, w, 4) 0..1 of the box at L["box"] = (x0, y0, x1, y1) in frame pixels
    L["ids"]     uint8 (h, w): ID_WALKER where the person is, 0 elsewhere (flat, no blur)
    L["height"]  float (h, w): pixels of height (0 outside), 0.25 px per grey level in the SVG pass
    L["normal"]  uint8 (h, w, 3): the normal pass of the other parts (sRGB(n*0.5+0.5), 0 where there is no person)
    L["feet"]    [(x, y, lift_m, planted)] screen position of each foot's lowest point, for contact shadows and tests

The person walks toward `facing` (-1 = screen left, +1 = right). Everything is a function of c and the settings; no random.

Settings (Walker(...) or layers(...)):
    person      a key of PEOPLE or a dict: height (m), colours (skin, hair, top, shirt, legs, shoe, sole, bag), bag kind
                ("backpack" | "shoulder"), coat (hem length as a fraction of height below the waist, 0 = no coat)
    px_per_m    screen pixels per metre at the person's depth: the size comes from the camera, never from the part
    stride      metres per walking cycle (two steps; default 1.2 = 1.2 m/s at 24 frames per cycle)
    state       "walk" (needs c), "stand" (feet together), both take look
    look        0..1 head tipped back to look up (0 = level); in "stand" the whole upper body leans back a few degrees
    settle      0..1 the stop: the walk at cycle n + SETTLE_PHASE turns into standing without the near foot moving (pose())
    facing      -1 or +1

Motion contract: the hip's ground position is x(c) = x0 + facing * stride * px_per_m * c. The caller moves the person by that
amount and passes the SAME x to layers(): planted feet then stand still on the ground (the part puts them there; the
check is in tests/test_walker.py and in `contacts()`). Stance 60 % of the cycle, double support 10 % twice; heel strike,
flat foot, heel-off about the ball; the swing foot clears the ground. Hip height is the largest the legs allow, so the
body bobs on its own.

Three passes line up because they are one SVG drawn three times (modes "color", "ids", "height"), the ids with crisp
edges. The height pass is a blurred dome per part (0.25 px per grey level), near parts higher than far ones.
`shade()` lights the colour pass from the height pass with lights you give it; `contact_shadow()` and `cast_shadow()`
make the shadows on the ground. Far-side limbs are painted 0.82 darker so two legs read as two.
"""
import io
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np  # noqa: E402
from PIL import Image  # noqa: E402
import kit  # noqa: E402

ID_WALKER = 6
CYCLE_FRAMES = 24                 # one walking cycle (two steps) at 24 fps = 1 s
STRIDE = 1.2                      # metres per cycle
DUTY = 0.6                        # fraction of the cycle a foot is on the ground
HS_END, HO_START = 0.08, 0.42     # heel strike ends / heel-off starts (fractions of the cycle)
THETA_HS, THETA_TO = 18.0, -40.0  # foot pitch at heel strike / toe-off (degrees, + = toe up)
FAR = 0.82                        # far-side limbs are this much darker

# ---- proportions as fractions of height (Drillis & Contini)
THIGH, SHANK, ANKLE = 0.245, 0.246, 0.039
TORSO = 0.288                     # hip joint to shoulder joint
UARM, FARM = 0.186, 0.150         # upper arm, forearm to the wrist; hand adds 0.05
HEAD_C = 0.112                    # shoulder joint to head centre
BALL, HEEL, TOE = 0.085, 0.040, 0.113   # ball / heel (behind) / toe tip (ahead) from the ankle, along the foot
# torso depth (back, front) at stations from hip (0) to shoulder (1)
TORSO_PROFILE = [(0.0, -0.058, 0.060), (0.35, -0.050, 0.054), (0.72, -0.062, 0.068), (1.0, -0.048, 0.044)]
# head outline in head units (forward, up), facing +x, centre at 0
HEAD = [(0.000, 0.066), (0.034, 0.058), (0.054, 0.030), (0.058, 0.004), (0.074, -0.016), (0.058, -0.026), (0.057, -0.040),
        (0.044, -0.062), (0.008, -0.063), (-0.030, -0.042), (-0.054, -0.010), (-0.056, 0.032), (-0.034, 0.060)]

PEOPLE = {
    # a student after school: pale grey-blue summer shirt (a dark jacket vanishes on the dark wall), navy trousers, dark trousers, a pale school bag on the back
    "student": dict(height=1.55, skin="#e9c4a2", hair="#1d1b20", top="#d3d9e6", shirt="#f4f4f2", legs="#2c3149",
                    shoe="#1c1c20", sole="#e9e9e9", turn=1.0, bag="#a98f5e", bag_kind="backpack", coat=0.0),
    # an office worker going home: knee-length beige coat, a brown shoulder bag
    "office": dict(height=1.70, skin="#ecc5a2", hair="#5a4638", top="#d6c6a0", shirt="#f2eee6", legs="#a9adbb",
                   shoe="#2b2826", sole="#5a5450", turn=1.0, bag="#7b4a2a", bag_kind="shoulder", coat=0.27),
}


# ------------------------------------------------------------------ the walk (metres, y up, x forward, hip-relative)
def _ease(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)


def _rot(v, deg):
    a = math.radians(deg)
    return (v[0] * math.cos(a) - v[1] * math.sin(a), v[0] * math.sin(a) + v[1] * math.cos(a))


def _theta_swing(s):
    keys = [(0.0, THETA_TO), (0.35, -6.0), (0.72, 10.0), (1.0, THETA_HS)]
    for (s0, a0), (s1, a1) in zip(keys, keys[1:]):
        if s <= s1:
            return a0 + (a1 - a0) * _ease((s - s0) / (s1 - s0))
    return keys[-1][1]


def _foot(c, offset, H, stride, clear):
    """One foot of the walking cycle in the GROUND frame (metres): ankle (x, y) and foot pitch (deg), heel-contact
    state. c = cycles; offset = 0 for the near leg, 0.5 for the far one. The planted foot is a function of the step index
    only, so it does not move while it is on the ground."""
    ah, hb, bf = ANKLE * H, HEEL * H, TOE * H     # bf: the toe-off pivot is the toe tip
    n = math.floor(c - offset)
    u = c - offset - n
    X = stride * (n + offset + 0.3)                  # flat-foot ankle position of this step
    if u < DUTY:
        if u < HS_END:                               # heel strike: turn about the heel point
            th = THETA_HS * (1 - _ease(u / HS_END))
            hx = X - hb
            ax, ay = _rot((hb, ah), th)
            return (hx + ax, ay), th, True
        if u < HO_START:                             # flat foot
            return (X, ah), 0.0, True
        th = THETA_TO * _ease((u - HO_START) / (DUTY - HO_START))     # heel-off: turn about the ball
        bx = X + bf
        ax, ay = _rot((-bf, ah), th)
        return (bx + ax, ay), th, True
    s = (u - DUTY) / (1 - DUTY)                      # swing: from toe-off to the next heel strike
    a0 = _rot((-bf, ah), THETA_TO)
    p0 = (X + bf + a0[0], a0[1])
    a1 = _rot((hb, ah), THETA_HS)
    p1 = (stride * (n + 1 + offset + 0.3) - hb + a1[0], a1[1])
    e = _ease(s)
    x = p0[0] + (p1[0] - p0[0]) * e
    y = p0[1] + (p1[1] - p0[1]) * e + clear * math.sin(math.pi * s) ** 1.2
    return (x, y), _theta_swing(s), False


def _two_bone(h, a, l1, l2):
    dx, dy = a[0] - h[0], a[1] - h[1]
    d = min(math.hypot(dx, dy), (l1 + l2) * 0.9999)
    A = math.acos(max(-1.0, min(1.0, (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d))))
    ang = math.atan2(dy, dx) + A                      # the knee bends forward (+x) for a leg that points down
    return (h[0] + l1 * math.cos(ang), h[1] + l1 * math.sin(ang))


def _softmin(vals, k=0.012):
    m = min(vals)
    return m - k * math.log(sum(math.exp(-(v - m) / k) for v in vals))


def settle_target(person, c, stride=STRIDE):
    """For a stop: with `settle` = 1 the walking pose at cycle `c` turns into standing with the NEAR foot where it is. Returns
    (far ankle x, hip x offset) hip-relative, metres. The far foot goes beside the near one (a gap of STANCE x H) and the hip moves
    over the middle of the two feet. Valid for c between n + 0.1 (the far foot has left the ground) and n + 0.42 (the near foot is
    still flat): the near foot is then planted where the walk puts it, so nothing slides."""
    H = person["height"]
    X = stride * (math.floor(c) + 0.3)
    near_x = X - stride * c
    far_x = near_x - STANCE * H
    return far_x, 0.5 * (near_x + far_x)


STANCE = 0.30                # gap between the feet of a stop (fraction of height): wide enough to read as two legs
SETTLE_PHASE = 0.3          # cycle phase at which the near foot is flat and planted: a stop starts and ends here


def pose(person, c=0.0, state="walk", look=0.0, stride=STRIDE, settle=0.0):
    """The joints of one pose in metres, hip-relative (x forward, y up from the ground; hip x = 0).
    Returns dict: hip, shoulder, neck, head (centre), head_pitch, lean, then per side "near"/"far": knee, ankle, theta,
    planted, heel/ball/toe (ground contact points of the foot), elbow, wrist; and `ground` = hip ground x (metres).
    settle 0..1 (state "walk"): the stop. The pose turns from the walk at cycle c into standing beside the near foot: the far foot
    comes down next to it, the hip moves over the middle of the feet, the arms hang, the lean goes. Use it with c about
    n + SETTLE_PHASE; the near foot does not move at any settle."""
    H = person["height"]
    l1, l2 = THIGH * H, SHANK * H
    Lmax = 0.985 * (l1 + l2)
    out = {"H": H}
    if state == "stand":
        feet = {"near": ((0.030 * H, ANKLE * H), 0.0, True), "far": ((-0.028 * H, ANKLE * H), 0.0, True)}
        hx = 0.0
        out["ground"] = 0.0
    else:
        clear = 0.075 * H
        fn, ff = _foot(c, 0.0, H, stride, clear), _foot(c, 0.5, H, stride, clear)
        hx = stride * c
        feet = {"near": (( fn[0][0] - hx, fn[0][1]), fn[1], fn[2]), "far": ((ff[0][0] - hx, ff[0][1]), ff[1], ff[2])}
        out["ground"] = hx
    hip_dx = 0.0
    if settle > 0.0 and state == "walk":
        fx, hip_dx = settle_target(person, c, stride)
        (nx_, ny_), nth, npl = feet["near"]
        (px_, py_), pth, ppl = feet["far"]
        k = _ease(settle)
        feet["far"] = ((px_ + (fx - px_) * k, py_ + (ANKLE * H - py_) * k), pth * (1 - k), ppl or k >= 0.999)
        hip_dx *= k
    cands = []
    for (ax, ay), _, _ in feet.values():
        cands.append(ay + math.sqrt(max(Lmax ** 2 - (ax - hip_dx) ** 2, 1e-6)))
    hip = (hip_dx, _softmin(cands))
    out["hip"] = hip
    k_set = _ease(settle) if state == "walk" else 0.0
    lean = (4.0 if state == "walk" else 0.0) * (1 - k_set) - 6.0 * look          # degrees forward
    out["lean"] = lean
    sh = (hip[0] + TORSO * H * math.sin(math.radians(lean)), hip[1] + TORSO * H * math.cos(math.radians(lean)))
    out["shoulder"] = sh
    ang = math.radians
    for side, ((ax, ay), th, planted) in feet.items():
        knee = _two_bone(hip, (ax, ay), l1, l2)
        hb, bf, tf, ah = HEEL * H, BALL * H, TOE * H, ANKLE * H
        heel = tuple(np.add((ax, ay), _rot((-hb, -ah), th)))
        ball = tuple(np.add((ax, ay), _rot((bf, -ah), th)))
        toe = tuple(np.add((ax, ay), _rot((tf, -ah), th)))
        out[side] = dict(knee=knee, ankle=(ax, ay), theta=th, planted=planted, heel=heel, ball=ball, toe=toe)
    # arms swing against the leg on their side; the near arm goes with the far leg
    for side, other, ph in (("near", "far", 0.0), ("far", "near", 0.5)):
        rest = (6.0 if side == "near" else 1.0)
        if state == "walk":
            al = -26.0 * math.cos(2 * math.pi * (c - ph)) + 2.0
            flex = 12.0 + 24.0 * max(0.0, al) / 26.0
            al, flex = al + (rest - al) * k_set, flex + (10.0 - flex) * k_set
        else:
            al, flex = rest, 10.0
        ua, fa = math.radians(al), math.radians(al + flex)
        elbow = (sh[0] + UARM * H * math.sin(ua), sh[1] - UARM * H * math.cos(ua))
        wrist = (elbow[0] + FARM * H * math.sin(fa), elbow[1] - FARM * H * math.cos(fa))
        out[side].update(elbow=elbow, wrist=wrist, arm_angle=al)
    nu = lean * 0.6 - 30.0 * look                     # the neck tips back when looking up
    out["neck"] = (sh[0] + 0.045 * H * math.sin(ang(nu)), sh[1] + 0.045 * H * math.cos(ang(nu)))
    out["head"] = (sh[0] + HEAD_C * H * math.sin(ang(nu)), sh[1] + HEAD_C * H * math.cos(ang(nu)))
    out["head_pitch"] = 62.0 * look - lean * 0.3
    return out


def contacts(person, c, px_per_m, stride=STRIDE, facing=-1, state="walk", look=0.0, settle=0.0):
    """Screen-pixel offsets (x relative to the ground origin of cycle 0, y up from the ground) of each foot's heel, ball and
    toe tip, for sliding tests: a planted foot's contact point has the same x for as long as it is planted."""
    p = pose(person, c, state, look, stride, settle)
    gx = p["ground"]
    res = {}
    for side in ("near", "far"):
        d = p[side]
        res[side] = {k: ((gx + d[k][0]) * px_per_m * (1 if facing > 0 else -1), d[k][1] * px_per_m)
                     for k in ("heel", "ball", "toe")}
        res[side]["planted"] = d["planted"]
    return res


def _blur(a, sigma):
    r = int(3 * sigma + 1)
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma) ** 2)
    k /= k.sum()
    a = np.apply_along_axis(lambda v: np.convolve(v, k, "same"), 1, a)
    return np.apply_along_axis(lambda v: np.convolve(v, k, "same"), 0, a)


# ------------------------------------------------------------------ drawing
def _cap(p0, p1, r0, r1, n=7):
    """Tapered capsule outline from p0 (radius r0) to p1 (radius r1)."""
    dx, dy = p1[0] - p0[0], p1[1] - p0[1]
    L = math.hypot(dx, dy) or 1e-6
    tx, ty = dx / L, dy / L
    nx, ny = -ty, tx
    a = math.atan2(ny, nx)
    pts = []
    for i in range(n + 1):                            # around p1: +normal, the tip, -normal
        t = a - math.pi * i / n
        pts.append((p1[0] + r1 * math.cos(t), p1[1] + r1 * math.sin(t)))
    for i in range(n + 1):                            # around p0: -normal, the back, +normal
        t = a + math.pi - math.pi * i / n
        pts.append((p0[0] + r0 * math.cos(t), p0[1] + r0 * math.sin(t)))
    return pts


def _shade_hex(h, k):
    r, g, b = kit.hexrgb(h)
    return "#%02x%02x%02x" % (round(r * k), round(g * k), round(b * k))


class Walker:
    def __init__(self, person="student", px_per_m=183.0, stride=STRIDE, facing=-1, id_=ID_WALKER, lane=None, **overrides):
        self.person = dict(PEOPLE[person] if isinstance(person, str) else person)
        self.person.update(overrides)
        self.lane = lane                                 # street_lane.Lane: the person walks along a ground line in perspective
        assert lane is None or facing == -1
        self.s = float(px_per_m)
        self.stride = stride
        self.facing = facing
        self.id = id_

    def _s(self, x):
        """px per metre at the hip's screen x: constant, or the lane's perspective."""
        return self.lane.scale(x) if self.lane else self.s

    def _mapper(self, x, y):
        """Hip-relative metres (u forward, v up) -> the pseudo-metres T() turns into frame pixels. Without a lane it is the identity;
        with one every point goes through the lane's perspective (along the line, per point), so a point fixed on the ground
        stays fixed on the screen. Limb widths are added after this map and stay unsquashed."""
        if not self.lane:
            return lambda q: (q[0], q[1])
        s = self._s(x)

        def M(q):
            xs, ys = self.lane.joint(x, q)
            return (-(xs - x) / s, (y - ys) / s)
        return M

    # -- geometry -> parts (in frame pixels)
    def _parts(self, c, x, y, state, look, settle=0.0):
        P, s, f = self.person, self._s(x), self.facing
        H = P["height"]
        p0 = pose(P, c, state, look, self.stride, settle)
        M = self._mapper(x, y)
        p = dict(p0)
        turn = P.get("turn", 0.0)
        # three-quarter view: the lane runs ~43 deg off the camera axis, so the far shoulder and hip sit a little further ahead on the
        # screen and the near ones a little behind; limbs are moved as wholes (a constant offset on the ground: planted feet stay put)
        dh, ds = 0.05 * H * turn, 0.09 * H * turn
        off = {"near": (-dh, -ds), "far": (dh, ds)}
        sh_ = lambda q, o: (q[0] + o, q[1])
        for k in ("hip", "shoulder", "neck", "head"):
            p[k] = M(p0[k])
        for sd in ("near", "far"):
            d = dict(p0[sd])
            for k in ("knee", "ankle", "heel", "ball", "toe"):
                d[k] = M(sh_(p0[sd][k], off[sd][0]))
            for k in ("elbow", "wrist"):
                d[k] = M(sh_(p0[sd][k], off[sd][1]))
            d["hip_s"] = M(sh_(p0["hip"], off[sd][0]))
            d["sh_s"] = M(sh_(p0["shoulder"], off[sd][1]))
            p[sd] = d

        def T(q):                                       # metres hip-relative -> frame pixels
            return (x + f * s * q[0], y - s * q[1])

        def Tp(q):
            return [T(v) for v in q]

        parts = []

        def add(name, shapes, color, thick, layer, kind="path"):
            parts.append(dict(name=name, shapes=shapes, color=color, thick=thick * s, layer=layer))

        # head and hair first, in the head's own frame
        hc, hp = p["head"], p["head_pitch"]
        prof = [_rot((u * H, v * H), hp) for u, v in HEAD]
        head = [T((hc[0] + u, hc[1] + v)) for u, v in prof]
        # hair: a crescent over the back and top of the skull
        crescent = [(0.052, 0.030), (0.040, 0.062), (0.000, 0.074), (-0.036, 0.068), (-0.062, 0.036), (-0.064, -0.012), (-0.058, -0.046),
                    (-0.044, -0.046), (-0.030, -0.028), (-0.010, 0.000), (0.016, 0.014), (0.040, 0.024)]
        hair = [T((hc[0] + a, hc[1] + b)) for a, b in (_rot((u * H, v * H), hp) for u, v in crescent)]

        def side(sd, dark):
            k = FAR if dark else 1.0
            d = p[sd]
            hip = d["hip_s"]
            res = []
            # leg: thigh, shank, shoe
            l = []
            l.append(("thigh", kit.poly(Tp(_cap(hip, d["knee"], 0.047 * H, 0.037 * H))), _shade_hex(P["legs"], k), 0.090 * H, 0.0))
            l.append(("shank", kit.poly(Tp(_cap(d["knee"], d["ankle"], 0.036 * H, 0.025 * H))), _shade_hex(P["legs"], k), 0.062 * H, 0.0))
            th = d["theta"]
            ah = ANKLE * H
            shoe = [(-HEEL * H, -ah), (-HEEL * H - 0.003 * H, -ah + 0.030 * H), (-0.018 * H, 0.006 * H), (0.040 * H, 0.004 * H),
                    (0.075 * H, -0.014 * H), (TOE * H, -0.030 * H), (TOE * H, -ah)]
            a0 = sh_(p0[sd]["ankle"], off[sd][0])                  # the foot is a flat thing on the ground: through the perspective whole
            shoe = [T(M(tuple(np.add(a0, _rot(v, th))))) for v in shoe]
            sole = [(-HEEL * H, -ah), (-HEEL * H, -ah + 0.009 * H), (TOE * H, -ah + 0.009 * H), (TOE * H, -ah)]
            sole = [T(M(tuple(np.add(a0, _rot(v, th))))) for v in sole]
            l.append(("shoe", kit.poly(shoe), _shade_hex(P["shoe"], k), 0.055 * H, 0.0))
            l.append(("sole", kit.poly(sole), _shade_hex(P["sole"], k), 0.009 * H, 0.0))
            # arm: sleeve (upper arm + forearm) and hand
            sh = d["sh_s"]
            a = []
            sleeve = _shade_hex(P["top"], k)
            a.append(("uarm", kit.poly(Tp(_cap(sh, d["elbow"], 0.034 * H, 0.028 * H))), sleeve, 0.062 * H, 0.0))
            a.append(("farm", kit.poly(Tp(_cap(d["elbow"], d["wrist"], 0.027 * H, 0.020 * H))), sleeve, 0.050 * H, 0.0))
            ex = (d["wrist"][0] - d["elbow"][0], d["wrist"][1] - d["elbow"][1])
            el = math.hypot(*ex) or 1
            hand_end = (d["wrist"][0] + ex[0] / el * 0.055 * H, d["wrist"][1] + ex[1] / el * 0.055 * H)
            a.append(("hand", kit.poly(Tp(_cap(d["wrist"], hand_end, 0.021 * H, 0.016 * H))), _shade_hex(P["skin"], k), 0.040 * H, 0.0))
            return l, a

        near_leg, near_arm = side("near", False)
        far_leg, far_arm = side("far", True)

        # torso outline from the profile, along the spine from hip to shoulder
        hip, sh = p["hip"], p["shoulder"]
        ax = ((sh[0] - hip[0]), (sh[1] - hip[1]))
        al = math.hypot(*ax)
        tx, ty = ax[0] / al, ax[1] / al
        nx, ny = ty, -tx                                 # forward normal
        back, front = [], []
        for st, b, fr in TORSO_PROFILE:
            ctr = (hip[0] + ax[0] * st, hip[1] + ax[1] * st)
            wd = turn * H * (0.012 + 0.03 * st)                 # both shoulders show: wider than a profile
            back.append((ctr[0] + nx * (b * H - wd), ctr[1] + ny * (b * H - wd)))
            front.append((ctr[0] + nx * (fr * H + wd), ctr[1] + ny * (fr * H + wd)))
        torso_pts = back + front[::-1]
        torso_d = kit.smooth(Tp(torso_pts), True, 0.9)
        tcol = _shade_hex(P["top"], 0.88)                # the body a little darker than the sleeves: an arm in front of it reads
        # neck
        neck = kit.poly(Tp(_cap(p["neck"], (hc[0] - 0.0, hc[1] - 0.06 * H), 0.030 * H, 0.027 * H)))
        collar = None
        if P.get("shirt"):
            q = p["neck"]
            sp = [(0.030, 0.014), (0.036, -0.010), (0.000, -0.030), (-0.034, -0.012), (-0.030, 0.012)]
            collar = kit.poly(Tp([(q[0] + u * H, q[1] + v * H) for u, v in sp]))
        # bag
        bag = None
        strap = None
        if P["bag_kind"] == "backpack":
            c0 = (hip[0] + ax[0] * 0.58 + nx * (-0.058 - 0.060) * H, hip[1] + ax[1] * 0.58 + ny * (-0.058 - 0.060) * H)
            hw, hh = 0.062 * H, 0.130 * H
            bag = [(c0[0] + tx * v + nx * u, c0[1] + ty * v + ny * u) for u, v in
                   ((-hw, -hh), (hw * 0.55, -hh), (hw * 0.75, -hh * 0.75), (hw * 0.7, hh * 0.8), (hw * 0.2, hh), (-hw, hh * 0.9))]
            bag = kit.smooth(Tp(bag), True, 0.35)
        else:
            c0 = (hip[0] + ax[0] * 0.05 + nx * (-0.100 * H), hip[1] + ax[1] * 0.02 - 0.010 * H)
            hw, hh = 0.060 * H, 0.062 * H
            bag = [(c0[0] + u, c0[1] + v) for u, v in ((-hw, -hh), (hw, -hh), (hw, hh), (-hw, hh))]
            bag = kit.poly(Tp(bag))
            s0 = (sh[0] + nx * 0.040 * H, sh[1] + ny * 0.040 * H)
            s1 = (c0[0], c0[1] + hh)
            strap = kit.poly(Tp(_cap(s0, s1, 0.007 * H, 0.007 * H, 3)))
        # coat skirt (office)
        skirt = None
        if P.get("coat"):
            hem = P["coat"] * H
            kn, kf = p["near"]["knee"], p["far"]["knee"]
            def along(a, b, t):
                return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
            # hem sits on the thighs, slightly out so the swing of the legs moves it
            kk = [along(hip, kn, 1.0), along(hip, kf, 1.0)]
            bx, by = hip[0] + nx * -0.062 * H, hip[1] - 0.0 * H
            fx = hip[0] + nx * 0.066 * H
            pts_h = sorted(kk, key=lambda q: q[0])
            skirt_pts = [(bx - 0.015 * H * turn, hip[1] + 0.030 * H), (pts_h[0][0] - (0.050 + 0.015 * turn) * H, pts_h[0][1] - 0.012 * H + 0.0),
                         (pts_h[1][0] + (0.050 + 0.015 * turn) * H, pts_h[1][1] - 0.012 * H), (fx + 0.015 * H * turn, hip[1] + 0.030 * H)]
            skirt = kit.smooth(Tp(skirt_pts), True, 0.5)
        # ---- assemble in drawing order (far to near)
        def pa(group, layer):
            for (nm, d, col, thick, _) in group:
                add(nm, [d], col, thick, layer)
        pa(far_arm, 5)
        pa(far_leg, 0)
        if P["bag_kind"] == "backpack":
            add("bag", [bag], P["bag"], 0.12 * H, 12)
        else:
            add("bag", [bag], P["bag"], 0.12 * H, 12)
        add("torso", [torso_d], tcol, 0.12 * H, 8)
        if strap:
            add("strap", [strap], _shade_hex(P["bag"], 0.7), 0.012 * H, 20)
        pa(near_leg, 10)
        if skirt:
            add("coat", [skirt], tcol, 0.10 * H, 14)
        add("neck", [neck], P["skin"], 0.054 * H, 8)
        if collar:
            add("collar", [collar], P["shirt"], 0.03 * H, 16)
        add("head", [kit.smooth(head, True, 0.8)], P["skin"], 0.105 * H, 14)
        add("hair", [kit.poly(hair)], P["hair"], 0.020 * H, 22)
        pa(near_arm, 24)
        return parts, p

    def svg(self, c, x, y, mode, state="walk", look=0.0, size=None, origin=(0, 0), settle=0.0):
        """SVG string for one pass over the box `size` = (w, h) starting at `origin` (frame pixels)."""
        parts, _ = self._parts(c, x, y, state, look, settle)
        w, h = size
        ox, oy = origin
        defs, body = [], []
        for i, pt in enumerate(parts):
            d = "".join(pt["shapes"])
            if mode == "color":
                body.append(f'<path d="{d}" fill="{pt["color"]}"/>')
            elif mode == "ids":
                body.append(f'<path d="{d}" fill="rgb({self.id},{self.id},{self.id})"/>')
            elif mode == "shadow":
                body.append(f'<path d="{d}" fill="#000"/>')
            else:                                      # height: a blurred dome per part
                lvl = min(255, round((0.5 * pt["thick"] + pt["layer"]) / kit.HEIGHT_PX_PER_LEVEL))
                sg = max(0.9, 0.24 * pt["thick"])
                defs.append(f'<filter id="wh{i}" x="-40%" y="-40%" width="180%" height="180%" color-interpolation-filters="sRGB">'
                            f'<feGaussianBlur stdDeviation="{sg:.2f}"/></filter>')
                body.append(f'<g filter="url(#wh{i})"><path d="{d}" fill="rgb({lvl},{lvl},{lvl})"/></g>')
        bg = '<rect x="0" y="0" width="100%" height="100%" fill="#000"/>' if mode in ("ids", "height") else ""
        crisp = ' shape-rendering="crispEdges"' if mode == "ids" else ""
        return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="{ox} {oy} {w} {h}"{crisp}>'
                f'<defs>{"".join(defs)}</defs>{bg}<g id="walker">{"".join(body)}</g></svg>')

    def box(self, x, y, margin=24):
        H = self.person["height"] * self._s(x)
        w = H * 0.62
        return (int(x - w - margin), int(y - H * 1.06 - margin), int(x + w + margin), int(y + 0.12 * H + margin))

    def layers(self, c, x, y, state="walk", look=0.0, box=None, frame=(1080, 1440), settle=0.0):
        """The three passes (and normals) of one pose, cropped to `box` (default: around the person, clipped to the frame).
        settle: see pose(); the stop."""
        import koi_pond as kp
        b = list(box or self.box(x, y))
        b[0], b[1], b[2], b[3] = max(0, b[0]), max(0, b[1]), min(frame[0], b[2]), min(frame[1], b[3])
        w, h = b[2] - b[0], b[3] - b[1]

        def rend(mode):
            im = Image.open(io.BytesIO(bytes(kp.render(self.svg(c, x, y, mode, state, look, (w, h), (b[0], b[1]), settle), w, h)))).convert("RGBA")
            return np.asarray(im).astype(np.float32) / 255

        col = rend("color")
        sil = rend("shadow")[..., 3]
        ids = (rend("ids")[..., 0] * 255 > 0.5 * self.id).astype(np.uint8) * self.id
        hgt = rend("height")[..., 0] * 255 * kit.HEIGHT_PX_PER_LEVEL
        hgt = _blur(hgt, 1.3)                          # the 8-bit levels would show as a dotted texture in the normals
        hgt = np.where(ids > 0, hgt, 0.0)
        col[..., 3] = np.where(ids > 0, np.maximum(col[..., 3], 1.0), col[..., 3] * (sil > 0.5))
        nrm, nf = kp.make_normal(hgt, ids)
        p = pose(self.person, c, state, look, self.stride, settle)
        feet = []
        M = self._mapper(x, y)
        for side in ("near", "far"):
            d = p[side]
            low = min(d["heel"], d["toe"], key=lambda q: q[1])
            q = M(low)
            feet.append((x + self.facing * self._s(x) * q[0], y - self._s(x) * q[1], low[1], d["planted"]))
        return dict(box=tuple(b), color=col, ids=ids, height=hgt, normal=nrm, normal_f=nf, feet=feet, pose=p)


# ------------------------------------------------------------------ the scene's light on the body, and shadows
def shade(color, normal_f, ids, ambient, lights, haze=None):
    """Light the flat colour pass. normal_f: float normals (view space x right, y up, z to the camera); lights: list of
    (direction (x right, y up, z to the camera), rgb 0..1, strength) -> ambient + sum(max(0, n.L) * rgb * strength).
    The colour keeps its hue: the result is the albedo times the light, clipped, never bleached. haze = (rgb, amount)
    blends toward the colour of the space between. Returns RGB float 0..1 (the alpha stays in color[..., 3])."""
    alb = color[..., :3]
    light = np.ones_like(alb) * np.asarray(ambient, np.float32)
    for d, rgb, k in lights:
        d = np.asarray(d, np.float32)
        d = d / np.linalg.norm(d)
        lam = np.clip(normal_f @ d, 0, 1)[..., None]
        k_ = k(normal_f) if callable(k) else k
        light = light + lam * np.asarray(rgb, np.float32) * k_
    out = np.clip(alb * light, 0, 1)
    if haze is not None:
        out = out * (1 - haze[1]) + np.asarray(haze[0], np.float32) * haze[1]
    return out


def contact_shadow(size, feet, px_per_m, strength=0.45, width_m=0.55, depth_m=0.10, origin=(0, 0)):
    """A soft dark ellipse under each foot, darker the closer the foot is to the ground (lift in metres). Returns alpha
    (h, w) 0..1 over the box of `size` starting at `origin`: composite it as black * alpha under the person."""
    h, w = size
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    a = np.zeros((h, w), np.float32)
    for fx, fy, lift, planted in feet:
        k = math.exp(-lift / 0.05) * (1.0 if planted else 0.7)
        ex, ey = (fx - origin[0]), (fy - origin[1])
        rx, ry = width_m * px_per_m / 2, depth_m * px_per_m / 2 + 1.5
        d = ((xx - ex) / rx) ** 2 + ((yy - ey) / ry) ** 2
        a = np.maximum(a, strength * k * np.exp(-d * 1.6))
    return a


def cast_shadow(sil, foot_y, lamp_x, lamp_h, depth_gap, px_per_m, rows_per_m_depth, strength=0.5, origin=(0, 0), blur=1.2):
    """The person's shadow on the ground from a lamp above (lamp_x screen x, lamp_h height in metres, depth_gap = how
    much nearer the camera than the person the lamp is, in metres). sil: alpha (h, w) of the person. A silhouette point
    at height z lands on the ground at lateral x + (x - lamp_x) k and further from the camera by depth_gap k, with
    k = z / (lamp_h - z). Seen at eye level the depth part is only a few rows. Returns alpha (h, w) like sil."""
    h, w = sil.shape
    ys, xs = np.nonzero(sil > 0.3)
    out = np.zeros((h, w), np.float32)
    if len(ys) == 0:
        return out
    z = np.clip((foot_y - (ys + origin[1])) / px_per_m, 0, lamp_h - 0.3)
    k = z / (lamp_h - z)
    sx = (xs + origin[0]) + ((xs + origin[0]) - lamp_x) * k
    sy = foot_y - depth_gap * k * rows_per_m_depth
    xi, yi = np.round(sx - origin[0]).astype(int), np.round(sy - origin[1]).astype(int)
    ok = (xi >= 0) & (xi < w) & (yi >= 0) & (yi < h)
    np.add.at(out, (yi[ok], xi[ok]), 1.0)
    out = np.minimum(1.0, out / 2.0)
    # soften a little
    r = 2
    kx = np.exp(-0.5 * (np.arange(-r, r + 1) / blur) ** 2)
    kx /= kx.sum()
    out = np.apply_along_axis(lambda v: np.convolve(v, kx, "same"), 1, out)
    out = np.apply_along_axis(lambda v: np.convolve(v, kx, "same"), 0, out)
    return np.clip(out * strength * 1.6, 0, strength)
