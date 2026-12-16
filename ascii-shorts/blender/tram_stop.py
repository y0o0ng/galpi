"""③ by Blender, S1b: a voxel diorama of a seaside hill town slice with a tram stop at its foot, at blue hour (a still, rendered as 3 identical frames).

blender -b -P blender/tram_stop.py -- --out <dir or png> [--frame N] [--samples S] [--size WxH] [--hdr <dir>] [--passes <dir>]
Same command line and outputs as lotus.py (display, --hdr luminance, --passes normal and object index). S2: the scene is a seamless
576-frame loop (24 s at 24 fps); --frame N poses frame N (1-based) alone; TRAM_FRAMES="1,100,200" (environment) renders those frames as
<out>/<frame>.png in one run. Everything moving is a pure function of the frame (animate()); the wind and the petals are blender/particles.py.

One voxel is 0.1 units (0.25 m). The ground block is 70 x 74 voxels with the track along x and the hill rising along y in four terraces. The camera is
orthographic, 30 degrees down, turned 45 degrees (2:1 pixel isometric): sx = (x + y) * 0.707, so x runs right and toward the
camera, y right and away. pass_index: 1 ground/platform, 2 rails, 3 tram, 4 people, 5 poles/lamps/signal/
wires, 6 tree/foliage, 7 houses, 8 small props, 9 moon/stars, 10 sea.
"""
import math, os, random, sys
import bpy, bmesh, mathutils
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import args, render, look_at
import kit
from kit import PAL
from voxel import mesh_object, Grid
import particles
from particles import lean

FPS, FRAMES = 24, particles.LOOP
V = 0.1                                   # voxel size in scene units
SX, SY, ZMIN = 70, 92, -26
ELEV, AZ = 30.0, 45.0                     # 2:1 pixel isometric: a horizontal voxel edge steps 2 px across, 1 px up
PX_W = 360                                # the pixel-art render width
ORTHO = PX_W * V * math.sqrt(0.5) / 2     # a voxel's horizontal edge spans exactly 2 px across at PX_W
TARGET = (35, 37, 15)                     # voxel coordinates the camera looks at; centre_target() moves it to centre the diorama
SHIFT_Y = 0.0
SEA_Z = -34                               # voxels
HORIZON = 0.42                            # window y (0 bottom, 1 top) of the sea's far edge
IDS = {"ground": 1, "rails": 2, "tram": 3, "people": 4, "poles": 5, "tree": 6, "houses": 7, "props": 8, "stars": 9, "sea": 10}
LAMP_W = 90.0
MOON_W, FILL_W = 1.2, 0.9
MOVERS = ("tram_", "b_", "p1_", "p2_", "w_", "petal")
lights = []                               # (name, world position) of the lamp heads, set while building
CLIP = (0.0, SX * V)                      # things that leave the block through its ends (tram, people) are cut off here
ANIM = {}                                 # what animate() poses, filled while building
LIGHTS = {}                               # point lights by name

# the timeline, in frames (0-based) of the 576-frame loop
ARRIVE = (24, 152)                        # the tram rolls in from the left end and stops, rear x from X_IN to TX
DOOR_OPEN, DOOR_CLOSE = 164, 306          # leaf steps start here, 3 frames per voxel
DEPART = (336, 436)                       # it accelerates out to the right until its tail has left the block
X_IN = -37                                # rear x with the whole tram left of the block
BLINK = ((16, 160), (328, 444))           # the crossing lamps alternate while the tram approaches and while it leaves
BLINK_HALF = 12
HOP = {"walk": (12, 0.25, 1.6), "run": (8, 0.425, 1.8)}   # gait: frames per hop, voxels per frame (a hop covers frames x speed), hop height in voxels
WINDOWS = {3: ((120, 450),), 6: ((0, 260), (420, 576))}   # house index -> frames in which its first window is lit



def put(name, grid, off, kind, **kw):
    return mesh_object(name, grid, PAL, off, V, IDS[kind], **kw)


def _h(x, y, s=5):
    from voxel import _hash
    return _hash(int(x), int(y), 0, s)


# terraces up the hill: (y from, y to, top z); the lane of steps runs through all of them
TER = [(30, 46, 7), (46, 62, 14), (62, 77, 21), (77, 92, 28)]   # four terraces 15-16 deep, walls 6-7 high
PATH = 4                                  # rows of paving along each terrace's wall edge
LANE = (31, 37)                           # x range of the stair lane
LANE2 = (60, 66)                          # the crossing's own stairs, up to the first terrace only
PL = (6, 58)                              # platform x range
ROAD = (58, 66)                           # the road over the track
TX = 14                                   # the tram's x
DOOR_X = TX + 18                          # the doorway's centre x (the animated door is the tram's middle one, 16..20)


def top_map():
    top = np.zeros((SX, SY), int)
    for x in range(SX):
        for y in range(SY):
            if 11 <= y < 18 and PL[0] <= x < PL[1]:
                top[x, y] = 2
            elif ROAD[0] <= x < ROAD[1] and 19 <= y < 30:
                top[x, y] = 2
            elif y >= TER[0][0]:
                prev = 0
                for i, (y0, y1, z) in enumerate(TER):
                    if y0 <= y < y1:
                        top[x, y] = z
                        if LANE[0] <= x < LANE[1] or (i == 0 and LANE2[0] <= x < LANE2[1]):
                            top[x, y] = min(z, prev + (y - y0) + 1)
                    prev = z
    return top


def ground_part():
    top = top_map()
    tm = [["pave"] * SY for _ in range(SX)]
    sm = [["pave2"] * SY for _ in range(SX)]
    for x in range(SX):
        for y in range(SY):
            r = _h(x, y)
            if y < 19:
                tm[x][y] = "pave" if ((x // 4 + y // 4) % 2 == 0) else "pave2"
                sm[x][y] = "pave_s"
                if 11 <= y < 18 and PL[0] <= x < PL[1]:
                    tm[x][y] = "plat_edge" if y == 17 else ("plat" if (x // 3 + y // 3) % 2 == 0 else "plat2")
                    sm[x][y] = "plat_side"
                if ROAD[0] <= x < ROAD[1] and 3 <= y < 17:        # zebra
                    tm[x][y] = "stripe" if y % 4 < 2 else "asph"; sm[x][y] = "asph2"
            elif y < 30:
                tm[x][y] = "gravel" if r > 0.25 else ("gravel2" if _h(y, x) > 0.5 else "gravel3")
                sm[x][y] = "gravel2"
                if ROAD[0] <= x < ROAD[1]:
                    tm[x][y] = "asph" if (x + y) % 5 else "asph2"; sm[x][y] = "asph2"
            else:
                i = max(k for k, (y0, y1, z) in enumerate(TER) if y >= y0)
                lane = LANE[0] <= x < LANE[1] or (i == 0 and LANE2[0] <= x < LANE2[1])
                if lane:
                    tm[x][y] = "steps" if y % 2 else "steps2"; sm[x][y] = "steps2"
                elif y - TER[i][0] < PATH:
                    tm[x][y] = "pave" if (x // 3 + y) % 2 == 0 else "pave2"; sm[x][y] = "dirt1"
                else:
                    tm[x][y] = "grass" if r < 0.5 else "grass2" if r < 0.85 else "grass3"
                    if r > 0.97:
                        tm[x][y] = "flw_w" if r > 0.985 else "flw_y"
                    sm[x][y] = "dirt1"

    def wall(x, y, z):
        if y >= TER[0][0] and top[x, y - 1] <= z < top[x, y] - 1:
            return "wall_top" if z == top[x, y] - 2 else ("wall" if (x // 4 + z // 2) % 2 else "wall2")
        return None
    return kit.ground((SX, SY), ZMIN, top, tm, sm, wall)


def build():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.fps = FPS
    sc.frame_start, sc.frame_end = 1, FRAMES

    g, z0 = ground_part()
    put("ground", g, (0, 0, z0), "ground", jitter=0.035)
    put("rails", kit.rails(SX, skip=[ROAD]), (0, 20, 0), "rails")

    # tram (stopped at the platform, front toward +x, second door open)
    t = kit.tram(open_door=1, animated=True)
    to = (TX, 20, 0)
    ANIM["tram"] = []
    for nm, key, kw in (("body", "body", {}), ("glass", "glass", {}), ("under", "under", {}), ("lights", "light", {"jitter": 0}),
                        ("pantograph", "pantograph", {})):
        ANIM["tram"].append(put(f"tram_{nm}", t[key], to, "tram", pivot=to, clip=CLIP, **kw))
    for k, d in enumerate(t["doors"]):
        if d is not None:
            ANIM["tram"].append(put(f"tram_door{k}", d, to, "tram", pivot=to, clip=CLIP))
    ANIM["leaves"] = [put(f"tram_leaf{k}", lf, to, "tram", pivot=to, clip=CLIP) for k, lf in enumerate(t["leaves"])]

    # people: rigid voxel figures (no limbs that move), one object per facing; animate() hops them along their paths. "b" sits on the bench
    # the whole loop; "p1" and "p2" get off and leave to the right behind the lodge; "w" hurries in from behind the lodge and boards
    ANIM["walkers"] = {}
    for nm, spec, facings in (("b", ("coat_mus", "pants_t", "hair_b", "skin3", "bag", False), ("+y",)),
                              ("p1", ("coat_red", "pants_b", "hair_y", "skin2", "pack", False), ("+y", "-x", "-y", "+x")),
                              ("p2", ("shirt_w", "skirt", "hair_k", "skin3", "scarf", False), ("+y", "-x", "-y", "+x")),
                              ("w", ("coat_navy", "pants_d", "hair_k", "skin1", "hat", True), ("+y", "-x", "-y", "+x"))):
        ANIM["walkers"][nm] = {}
        for fc in facings:
            g = kit.walker(spec[0], spec[1], spec[2], spec[3], "stand", spec[4], spec[5], fc)
            ANIM["walkers"][nm][fc] = put(f"{nm}_{fc}", g, (0, 0, 0), "people", pivot=(3, 3, 0), clip=CLIP, emit=False)

    # covers at the block's ends: the tram comes out of a tunnel mouth at the left (the stone arch faces +x, toward the camera) and
    # goes behind a rock outcrop at the right; the two who get off, and the one who hurries in, pass behind the lodge at the platform's end
    put("cover_tunnel", kit.rock_mass(12, 12, 23, hole=[(0, 16, 1, 10), (16, 18, 2, 9), (18, 21, 3, 8)], seed=7), (0, 18, 0), "ground", jitter=0.035)
    put("cover_rock", kit.rock_mass(2, 11, 23, seed=11, profile=lambda x, y: 23 - (4, 2, 1, 0)[min(y, 10 - y, 3)] - (x == 0 and y % 3 == 0)),
        (68, 19, 0), "ground", jitter=0.035)
    put("cover_lodge", kit.hut(), (66, 3, 0), "houses")
    put("cover_bush1", kit.bush(6, 5, 3, 31), (3, 22, 23), "tree")
    put("cover_bush2", kit.bush(4, 7, 3, 32), (67, 21, 22), "tree")

    # lamps, signals, poles, wires
    for i, (x, y, z) in enumerate([(12, 13, 2), (57, 13, 2), (36, 5, 0)] + [(39, TER[i][0] + 3, TER[i][2]) for i in range(3)]):
        lg, head = kit.lamp_post(11 if i < 3 else 9)
        put(f"lamp{i}", lg, (x - 1, y - 1, z), "poles")
        lights.append((f"lamp{i}", ((x - 1 + head[0]) * V, (y - 1 + head[1]) * V, (z + head[2] - 0.5) * V)))
    for i, x in enumerate((57, 67)):
        sg, head = kit.signal(14, lamps=False)
        put(f"signal{i}", sg, (x - 1, 15, 0), "poles")
        for j, ly in enumerate((5, 3)):                  # the two red lamps: an unlit and a lit voxel each, swapped by animate()
            on, off = Grid(PAL, (1, 1, 1)), Grid(PAL, (1, 1, 1))
            on.set(0, 0, 0, "sig_red"); off.set(0, 0, 0, "sig_off")
            ANIM.setdefault("lamps", []).append((put(f"lamp_on{i}{j}", on, (x, 15 + ly, 11), "poles", jitter=0),
                                                 put(f"lamp_off{i}{j}", off, (x, 15 + ly, 11), "poles", jitter=0, emit=False), j, f"sig{i}{j}"))
            lights.append((f"sig{i}{j}", ((x + 0.5) * V, (15 + ly + 0.5) * V, 11.5 * V)))
    pg, ptop = kit.pole(20)
    poles = [(6, TER[0][0] + 2, TER[0][2]), (25, TER[0][0] + 2, TER[0][2])]   # clear of the stair lane
    for i, (x, y, z) in enumerate(poles):
        put(f"pole{i}", pg, (x - 3, y - 3, z), "poles")
    for i in range(len(poles) - 1):
        for dx in (0, 6):                     # wires along the crossarm
            a = (poles[i][0] - 3 + dx + 0.5, poles[i][1] - 3 + ptop[1], poles[i][2] + ptop[2])
            b = (poles[i + 1][0] - 3 + dx + 0.5, poles[i + 1][1] - 3 + ptop[1], poles[i + 1][2] + ptop[2])
            wg, wo = kit.wire(a, b, sag=2.0 + i)
            put(f"wire{i}_{dx}", wg, wo, "poles", jitter=0)

    # cherry trees and the houses stepping up the hill
    ANIM["sway"] = []                                  # (object, pivot in voxels, kind, amplitude, phase position)
    for nm, seed, R, th, off, amp in (("cherry", 4, 9, 9, (0, TER[0][0] - 1, TER[0][2]), 0.045),
                                      ("cherry2", 9, 7, 7, (SX - 24, TER[2][0] - 4, TER[2][2]), 0.06)):
        trunk, clumps, _, top = kit.cherry(seed=seed, R=R, trunk_h=th, split=True)
        put(nm, trunk, off, "tree")
        pv = (off[0] + top[0], off[1] + top[1], off[2] + top[2])
        for i, cg in enumerate(clumps):
            c = np.argwhere(cg.a > 0).mean(0)
            ANIM["sway"].append((put(f"{nm}_clump{i}", cg, off, "tree", pivot=pv, emit=False), pv, "tree", amp, (off[0] + c[0], off[1] + c[1])))
    rnd = random.Random(11)
    walls = ["plaster", "wall_pk", "wall_ye", "wall_bl", "wall_mi", "wall_wh", "w_plank", "plaster2"]
    roofs = [("roof_a", "roof_b"), ("roof_r", "roof_r2"), ("roof_g", "roof_g2"), ("roof_c", "roof_b"), ("roof_r", "roof_r2")]
    balconies = 0
    for row, (y0, y1, z) in enumerate(TER):
        x = 22 if row == 0 else (16 if row == 3 else 2)
        used = []
        while x < SX - 8:
            w = rnd.choice([8, 9, 10, 11])
            if row == 2 and x + w > SX - 24:
                break                                      # room for the second cherry tree
            if x < LANE[1] + 3 and x + w > LANE[0] - 3:
                x = LANE[1] + 3; continue                  # the lane and its lamps
            if row == 0 and x + w > LANE2[0] - 2 and x < LANE2[1] + 1:
                x = LANE2[1] + 1; continue
            if x + w > SX - 3:
                break
            d = rnd.choice([6, 7, 7, 8]); wh = rnd.choice([7, 8, 9, 10, 8]); rh = rnd.choice([4, 5, 5])
            two = wh >= 9
            yh = y1 - d - 1 - rnd.choice([0, 0, 1])      # against the wall of the terrace above; the front stays open
            seed = rnd.randint(1, 999)
            hi = ANIM.setdefault("nhouses", 0)
            ANIM["nhouses"] = hi + 1
            panes = []
            h = kit.house(w, d, wh, rh, rnd.choice(walls), rnd.choice(roofs), seed=seed, two_floors=two,
                          door_x=rnd.randint(2, max(2, w - 5)) if row < 2 else None, lit_p=0.62, toggle=0 if hi in WINDOWS else None, panes=panes)
            put(f"house{row}_{x}", h, (x, yh - 1, z), "houses")
            for pn in panes:                                   # a window that switches: a lit and an unlit pane, one rendered at a time
                dims = (pn[3] - pn[0], pn[4] - pn[1], pn[5] - pn[2])
                po = (x + pn[0], yh - 1 + pn[1], z + pn[2])
                lit, dark = Grid(PAL, dims), Grid(PAL, dims)
                lit.box(0, 0, 0, *dims, "win"); dark.box(0, 0, 0, *dims, "win_off")
                ANIM["windows"] = ANIM.get("windows", []) + [(put(f"winlit{hi}", lit, po, "houses", jitter=0), put(f"windark{hi}", dark, po, "houses", jitter=0, emit=False), WINDOWS[hi])]
            used.append((x - 1, x + w + 1))
            if two and balconies < 4 and row > 0 and rnd.random() < 0.6:
                balconies += 1
                bg, bc = kit.balcony(7, True, seed, split=True)
                bo = (x + 1 + (w - 7) // 2, yh - 2, z + wh - 5)
                put(f"balcony{row}_{x}", bg, bo, "houses")
                ANIM["sway"].append((put(f"bcloth{row}_{x}", bc, bo, "houses", pivot=(bo[0] + 3.5, bo[1], bo[2] + 4), emit=False),
                                     (bo[0] + 3.5, bo[1], bo[2] + 4), "cloth", 0.30, (bo[0] + 3.5, bo[1])))
            x += w + rnd.choice([0, 1])
        for k, bx in enumerate(range(2, SX - 8, 9)):             # the open strip in front of the houses: trees, washing, beds
            if row == 0 and bx < 24 or row == 2 and bx >= SX - 24 or row == 3 and bx < 15:
                continue
            if any(a < bx + 7 and bx < b for a, b in used) or LANE[0] - 3 <= bx < LANE[1] + 3 or (row == 0 and LANE2[0] - 3 <= bx < LANE2[1] + 1):
                continue
            kind = (k + row) % 3
            if kind == 0:
                by = y0 + PATH + 1 + k % 2
                ANIM["sway"].append((put(f"tree{row}_{bx}", kit.bush(6, 6, 5 + k % 3, 40 + k + row * 9), (bx, by, z), "tree", pivot=(bx + 3, by + 3, z), emit=False),
                                     (bx + 3, by + 3, z), "tree", 0.07, (bx + 3, by + 3)))
            elif kind == 1:
                ly = y0 + PATH + 2
                lg, cg = kit.laundry(7, 70 + k + row, split=True)
                put(f"laundry{row}_{bx}", lg, (bx, ly, z), "props")
                ANIM["sway"].append((put(f"cloth{row}_{bx}", cg, (bx, ly, z), "props", pivot=(bx + 3.5, ly, z + 5), emit=False),
                                     (bx + 3.5, ly, z + 5), "cloth", 0.35, (bx + 3.5, ly)))
            else:
                put(f"bed{row}_{bx}", kit.planter(6, 3, 80 + k + row), (bx, y0 + PATH + 2, z), "props")
        for bx in (4, 18, 44, 52):                           # hedges between the path and the houses
            if (row == 0 and bx < 24) or (row == 2 and bx >= SX - 24) or LANE[0] - 3 <= bx < LANE[1] + 3 or (row == 0 and bx > 40):
                continue
            put(f"hedge{row}_{bx}", kit.bush(6, 2, 2, 10 + row * 7 + bx % 5), (bx, y0 + PATH, z), "tree")
        blocked = [(LANE[0] - 3, LANE[1] + 3)]               # the path: benches, bicycles, pots, a cat, clear of the lane, poles and trees
        if row == 0:
            blocked += [(0, 23), (LANE2[0] - 2, LANE2[1] + 1)]
        items = [("bench", 6), ("bike", 6), ("pots", 9), ("cat", 4), ("bench", 6), ("pots2", 6)]
        x, n = 2 + row * 3, row
        while x < SX - 8:
            kind, w = items[n % len(items)]
            if any(x < b and a < x + w for a, b in blocked):
                x += 3; continue
            if kind == "bench":
                put(f"pbench{row}_{x}", kit.bench(6).rot90(2), (x, y0 + 1, z), "props")
            elif kind == "bike":
                put(f"bike{row}_{x}", kit.bicycle(), (x, y0 + 2, z), "props")
            elif kind == "pots":
                put(f"ppots{row}_{x}", kit.pots(3, 20 + row + x), (x, y0 + PATH - 2, z), "props")
            elif kind == "pots2":
                put(f"ppots{row}_{x}", kit.pots(2, 30 + row + x), (x, y0 + PATH - 2, z), "props")
            else:
                put(f"pcat{row}_{x}", kit.cat(), (x, y0 + 2, z), "props")
            x += w + 9; n += 1
    put("bush1", kit.bush(6, 4, 3, 1, dots=("bl2", "flw_w")), (24, TER[0][0] + 1, TER[0][2]), "tree")
    put("bush2", kit.bush(7, 4, 3, 2), (56, TER[0][0] + 1, TER[0][2]), "tree")

    put("tower", kit.tower(shaft=24), (4, TER[3][1] - 7, TER[3][2]), "houses")

    # small props
    put("bench", kit.bench(6).rot90(2), (TX + 3, 13, 2), "props")
    put("vending", kit.vending(), (8, 12, 2), "props", jitter=0.03)
    put("postbox", kit.post_box(), (23, 5, 0), "props")
    put("bin", kit.bin_(), (26, 16, 2), "props")
    put("stopsign", kit.stop_sign(), (7, 16, 2), "props")
    put("crates", kit.crates(), (40, 8, 0), "props")
    put("pots", kit.pots(3), (12, 3, 0), "props")
    put("pots2", kit.pots(2, 5), (48, 6, 0), "props")
    put("cat", kit.cat(), (12, 16, 2), "props")

    # blossom petals: the particle part, two swarms from the two cherry trees
    ANIM["swarms"] = [particles.swarm("blossom", 22, (5, 36, 18, 19, 46, 28), PAL, seed=1, voxel=V, bounds=(0, SX, 0, SY), name="petalA"),
                      particles.swarm("blossom", 18, (52, 64, 31, 61, 72, 40), PAL, seed=2, voxel=V, bounds=(0, SX, 0, SY), name="petalB")]

    center_target()
    cam_setup(sc)
    stars_moon(sc)
    sky_and_sea(sc)
    lighting(sc)
    return sc


def cam_basis():
    a, e = math.radians(AZ), math.radians(ELEV)
    d = mathutils.Vector((math.cos(e) * math.sin(a), -math.cos(e) * math.cos(a), math.sin(e)))   # toward the camera
    right = mathutils.Vector((math.cos(a), math.sin(a), 0))
    up = d.cross(right).normalized()                      # screen up
    return d, -d, right, up


def screen_extent():
    """Screen-space bounding box (right, up; units) of everything built so far, and its centre point in the world."""
    d, fwd, right, up = cam_basis()
    pts = []
    for ob in bpy.data.objects:
        if ob.name.startswith(MOVERS) or not hasattr(ob.data, "vertices"):
            continue                                      # what moves (and may sit off the block) does not frame the camera
        n = len(ob.data.vertices)
        co = np.empty(n * 3, np.float32); ob.data.vertices.foreach_get("co", co)
        m = np.array(ob.matrix_world, np.float64)
        w = co.reshape(-1, 3) @ m[:3, :3].T + m[:3, 3]
        pts.append(w)
    p = np.concatenate(pts)
    r = p @ np.array(right); u = p @ np.array(up)
    return (r.min(), r.max(), u.min(), u.max())


def center_target():
    """Move the look-at point so the diorama's screen bounding box is centred in the frame; report its share of it."""
    global TARGET
    bpy.context.view_layer.update()
    d, fwd, right, up = cam_basis()
    r0, r1, u0, u1 = screen_extent()
    T = mathutils.Vector(TARGET) * V
    dr = (r0 + r1) / 2 - T.dot(right); du = (u0 + u1) / 2 - T.dot(up)
    T = T + right * dr + up * du
    TARGET = tuple(T / V)
    print(f"extent {r1 - r0:.2f} x {u1 - u0:.2f} units of {ORTHO:.2f} x {ORTHO * 4 / 3:.2f}: width {(r1 - r0) / ORTHO:.1%}, height {(u1 - u0) / (ORTHO * 4 / 3):.1%}")


def cam_setup(sc):
    d, fwd, right, up = cam_basis()
    T = mathutils.Vector(TARGET) * V
    s = PX_W / ORTHO                                      # px per unit at the pixel size
    fx = (-T.dot(right) * s + PX_W / 2) % 1; fy = (-T.dot(up) * s + PX_W * 2 / 3) % 1
    T = T + right * (fx / s) + up * (fy / s)              # the voxel lattice's origin lands on a pixel corner
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    sc.collection.objects.link(cam); sc.camera = cam
    cam.data.type = "ORTHO"
    cam.data.ortho_scale = ORTHO
    cam.data.sensor_fit = "HORIZONTAL"
    cam.data.shift_y = SHIFT_Y
    cam.data.clip_start, cam.data.clip_end = 0.1, 300
    cam.location = T + d * 40
    look_at(cam, T)
    bpy.context.view_layer.update()


def screen_to_world(a, b, y_off):
    """World point at right offset a, forward offset b (units, horizontal) from the target, whose screen
    height is y_off units above the target's."""
    d, fwd, right, up = cam_basis()
    T = mathutils.Vector(TARGET) * V
    fh = mathutils.Vector((fwd.x, fwd.y, 0)).normalized()
    up_f = up.dot(fh)
    z = T.z + (y_off - up_f * b) / up.z
    return T + right * a + fh * b + mathutils.Vector((0, 0, z - T.z))


def sky_and_sea(sc):
    d, fwd, right, up = cam_basis()
    T = mathutils.Vector(TARGET) * V
    # world: camera rays see the sky gradient (by window height); everything else sees a dim blue ambient
    w = bpy.data.worlds.new("dusk"); sc.world = w
    w.use_nodes = True
    nt = w.node_tree
    for n in list(nt.nodes):
        if n.type != "OUTPUT_WORLD":
            nt.nodes.remove(n)
    out = nt.nodes["World Output"]
    bg = nt.nodes.new("ShaderNodeBackground")
    tc = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ"); nt.links.new(tc.outputs["Window"], sep.inputs[0])
    ramp = nt.nodes.new("ShaderNodeValToRGB"); nt.links.new(sep.outputs["Y"], ramp.inputs["Fac"])
    stops = [(0.0, "#010208"), (0.3, "#02040e"), (0.41, "#070b22"), (0.46, "#3a2848"), (0.49, "#5e3a50"), (0.53, "#0c1130"), (0.62, "#03050f"), (1.0, "#010208")]
    cr = ramp.color_ramp
    cr.elements[0].position = stops[0][0]; cr.elements[0].color = _rgba(stops[0][1])
    cr.elements[1].position = stops[-1][0]; cr.elements[1].color = _rgba(stops[-1][1])
    for p, c in stops[1:-1]:
        e = cr.elements.new(p); e.color = _rgba(c)
    lp = nt.nodes.new("ShaderNodeLightPath")
    mix = nt.nodes.new("ShaderNodeMixRGB")
    nt.links.new(lp.outputs["Is Camera Ray"], mix.inputs["Fac"])
    mix.inputs[1].default_value = (0.04, 0.055, 0.12, 1)
    nt.links.new(ramp.outputs["Color"], mix.inputs[2])
    nt.links.new(mix.outputs[0], bg.inputs["Color"])
    nt.links.new(bg.outputs[0], out.inputs["Surface"])

    # the sea: a flat plane far below, its far edge at the horizon, an emission of the sky's colours
    fh = mathutils.Vector((fwd.x, fwd.y, 0)).normalized()
    y_off = (HORIZON - 0.5 + SHIFT_Y) * ORTHO * 4 / 3 * 1.0
    far = screen_to_world(0, 0, 0)
    # horizon line: points at forward distance s on the plane z = SEA_Z, whose screen height is y_off
    up_f = up.dot(fh)
    zd = SEA_Z * V - T.z
    s = (y_off - up.z * zd) / up_f
    zc = SEA_Z * V
    base = mathutils.Vector((T.x, T.y, zc))
    quad = [base + right * a + fh * b for a, b in ((-60, s - 120), (60, s - 120), (60, s), (-60, s))]
    bm = bmesh.new()
    vs = [bm.verts.new(p) for p in quad]
    bm.faces.new(vs)
    me = bpy.data.meshes.new("sea"); bm.to_mesh(me); bm.free()
    ob = bpy.data.objects.new("sea", me); ob.pass_index = IDS["sea"]
    sc.collection.objects.link(ob)
    m = bpy.data.materials.new("sea"); m.use_nodes = True
    n2 = m.node_tree
    for n in list(n2.nodes):
        if n.type != "OUTPUT_MATERIAL":
            n2.nodes.remove(n)
    o = n2.nodes["Material Output"]
    em = n2.nodes.new("ShaderNodeEmission")
    tcx = n2.nodes.new("ShaderNodeTexCoord")
    sp = n2.nodes.new("ShaderNodeSeparateXYZ"); n2.links.new(tcx.outputs["Window"], sp.inputs[0])
    # horizon at HORIZON: remap window y so the ramp runs from the bottom (0) to the horizon (1)
    rm = n2.nodes.new("ShaderNodeMapRange"); rm.inputs["From Min"].default_value = 0.0
    rm.inputs["From Max"].default_value = HORIZON; rm.clamp = True
    n2.links.new(sp.outputs["Y"], rm.inputs["Value"])
    rp = n2.nodes.new("ShaderNodeValToRGB"); n2.links.new(rm.outputs["Result"], rp.inputs["Fac"])
    sstops = [(0.0, "#010206"), (0.4, "#02030c"), (0.75, "#060a1c"), (0.93, "#3a2848"), (1.0, "#5e3a50")]
    cr = rp.color_ramp
    cr.elements[0].position = 0.0; cr.elements[0].color = _rgba(sstops[0][1])
    cr.elements[1].position = 1.0; cr.elements[1].color = _rgba(sstops[-1][1])
    for p, c in sstops[1:-1]:
        e = cr.elements.new(p); e.color = _rgba(c)
    # glitter: stretched noise (long in screen x) lightens thin streaks, strongest near the horizon
    mp = n2.nodes.new("ShaderNodeMapping"); mp.inputs["Scale"].default_value = (7, 120, 1)
    n2.links.new(tcx.outputs["Window"], mp.inputs["Vector"])
    nz = n2.nodes.new("ShaderNodeTexNoise"); nz.inputs["Scale"].default_value = 1.0; nz.inputs["Detail"].default_value = 1.0
    n2.links.new(mp.outputs[0], nz.inputs["Vector"])
    th = n2.nodes.new("ShaderNodeMapRange"); th.inputs["From Min"].default_value = 0.58; th.inputs["From Max"].default_value = 0.7
    n2.links.new(nz.outputs["Fac"], th.inputs["Value"])
    gl = n2.nodes.new("ShaderNodeMixRGB"); gl.blend_type = "ADD"
    n2.links.new(th.outputs["Result"], gl.inputs["Fac"])
    n2.links.new(rp.outputs["Color"], gl.inputs[1])
    gl.inputs[2].default_value = _rgba("#2a3868")
    n2.links.new(gl.outputs[0], em.inputs["Color"])
    em.inputs["Strength"].default_value = 1.0
    n2.links.new(em.outputs[0], o.inputs["Surface"])
    me.materials.append(m)
    ob.visible_shadow = False


def _rgba(h):
    c = [int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    c = [x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c]
    return (*c, 1)


def stars_moon(sc):
    """A voxel moon and a scatter of single-voxel stars far behind the diorama, placed by screen position (units from the frame centre)."""
    mg = kit.moon(3)
    r = random.Random(5)
    ob = mesh_object("moon", mg, PAL, (0, 0, 0), 0.16, IDS["stars"], jitter=0)
    ob.location = screen_to_world(3.7, 120, 6.3)
    ob.rotation_euler = (0, 0, -math.radians(AZ))              # the disc's face (+x) turned toward the camera
    ob.visible_shadow = False
    sg = Grid(PAL, (1, 1, 1)); sg.set(0, 0, 0, "star")
    for i in range(55):
        a, y = r.uniform(-5.8, 5.8), r.uniform(1.4, 7.8)
        if (a - 3.7) ** 2 + (y - 6.3) ** 2 < 1.6:
            continue
        ob = mesh_object(f"star{i}", sg, PAL, (0, 0, 0), 0.05, IDS["stars"], jitter=0)
        ob.location = screen_to_world(a, 120, y)
        ob.rotation_euler = (0, 0, math.radians(AZ))
        ob.visible_shadow = False


def point(sc, name, pos, watts, color, size=0.05):
    l = bpy.data.lights.new(name, "POINT")
    l.energy, l.color, l.shadow_soft_size = watts, color, size
    ob = bpy.data.objects.new(name, l); ob.location = pos
    sc.collection.objects.link(ob)
    LIGHTS[name] = ob
    return ob


def lighting(sc):
    """Blue hour: a dim cool moon from behind-left and a fainter cool fill from the right keep the dark
    surfaces' forms; everything that brightens the scene is the scene's own light."""
    T = mathutils.Vector(TARGET) * V
    for name, energy, color, angle, direction in [("moon", MOON_W, (0.55, 0.66, 1.0), 4, (-1.0, -0.55, 0.45)),
                                                   ("fill", FILL_W, (0.45, 0.55, 1.0), 25, (0.8, -0.2, 0.7))]:
        l = bpy.data.lights.new(name, "SUN")
        l.energy, l.color, l.angle = energy, color, math.radians(angle)
        ob = bpy.data.objects.new(name, l)
        sc.collection.objects.link(ob)
        ob.location = T + mathutils.Vector(direction).normalized() * 30
        look_at(ob, T)
    for name, pos in lights:
        lamp = "lamp" in name
        point(sc, name, pos, LAMP_W if lamp else 0.0, (1.0, 0.72, 0.42) if lamp else (1.0, 0.2, 0.1), 0.04)   # signal lamps: animate() sets them
    # the vending machine, the tram's windows, door and headlight, and the lit houses light their surroundings
    point(sc, "vending_glow", (0.95, 1.25, 0.55), 10.0, (0.7, 0.85, 1.0))
    ANIM["tram_lights"] = [(point(sc, "headlight", ((TX + 36) * V + 0.3, 2.35, 0.55), 14.0, (1.0, 0.9, 0.7)), 36 * V + 0.3, 14.0)]
    for i, dx in enumerate((8, 20, 31)):
        ANIM["tram_lights"].append((point(sc, f"tram_glow{i}", ((TX + dx) * V, 1.65, 0.7), 9.0 if i == 1 else 6.0, (1.0, 0.72, 0.38)),
                                    dx * V, 9.0 if i == 1 else 6.0))
    for row, (y0, y1, z) in enumerate(TER):
        for i, x in enumerate((14, 50)):
            point(sc, f"house_glow{row}{i}", (x * V, (y0 + 2) * V, (z + 5) * V), 7.0, (1.0, 0.72, 0.42))


# ------------------------------------------------------------------ motion: everything below is a pure function of the frame

def show(ob, on):
    """Shown or not without hide_render: toggling visibility changes the renderer's sampling pattern for the whole frame (the noise
    jumps, seen as a flash of shimmer on every still surface), so a part that is off is scaled to nothing instead."""
    ob.scale = (1.0, 1.0, 1.0) if on else (1e-5, 1e-5, 1e-5)


def smooth(u):
    u = min(1.0, max(0.0, u))
    return u * u * (3 - 2 * u)


def tram_x(f):
    """Rear x of the tram: in from the left decelerating, still, out to the right accelerating (voxels)."""
    if f < ARRIVE[0]:
        return X_IN
    if f < ARRIVE[1]:
        u = (f - ARRIVE[0]) / (ARRIVE[1] - ARRIVE[0])
        return X_IN + (TX - X_IN) * (1 - (1 - u) ** 2)
    if f < DEPART[0]:
        return TX
    u = min(1.0, (f - DEPART[0]) / (DEPART[1] - DEPART[0]))
    return TX + (SX - TX) * u * u


def door_step(f):
    """(dy, dx): the leaves step out of the wall (1 voxel), then slide 2 voxels apart, 3 frames a step; closing is the reverse."""
    def seq(t):
        return min(3, max(0, int(t // 3) + 1)) if t >= 0 else 0         # 0 closed .. 3 fully open
    o = seq(f - DOOR_OPEN)
    c = seq(f - DOOR_CLOSE)
    n = o - c if f >= DOOR_CLOSE else o
    n = max(0, n)
    return (-1 if n > 0 else 0), max(0, n - 1)


def edge(x_world):
    return smooth((x_world / V + 4) / 8) * smooth((SX - 2 - x_world / V) / 8)     # the tram's lights fade out before the rock outcrop at the right end swallows it


def blink(f):
    """(lamp A lit, lamp B lit): the two lamps alternate while the tram approaches and leaves."""
    for a, b in BLINK:
        if a <= f < b:
            ph = ((f - a) // BLINK_HALF) % 2
            return ph == 0, ph == 1
    return False, False


def pt_on(pts, dist):
    """(x, y, facing) at distance dist along the polyline [(x, y), ...]; the last point beyond its end."""
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        seg = abs(x1 - x0) + abs(y1 - y0)
        dx, dy = (x1 > x0) - (x1 < x0), (y1 > y0) - (y1 < y0)
        fc = {(0, 1): "+y", (-1, 0): "-x", (0, -1): "-y", (1, 0): "+x"}[(dx, dy)]
        if dist <= seg:
            return x0 + dx * dist, y0 + dy * dist, fc
        dist -= seg
    return pts[-1][0], pts[-1][1], fc


def person_z(x, y):
    if y >= 19:
        return 3                                  # the tram's floor
    return 2 if 6 <= x < 58 else 0                # the platform, else the ground and the road


def hop_state(pts, t0, f, gait):
    """A figure hopping along a polyline from frame t0: (x, y, facing, z, (sx, sy, sz)), or None before it starts or after its end.
    A hop is one cycle of the gait's frames: the figure moves while it is in the air (eased, so it rests where it lands), rises and falls
    on a parabola, and is squashed a little on the frames it touches the ground. The ground height under the take-off and the landing
    point are blended over the hop, so the step at the door sill and at the platform's edge is a hop onto the new height."""
    if f < t0:
        return None
    n, sp, H = HOP[gait]
    stride = sp * n
    total = sum(abs(x1 - x0) + abs(y1 - y0) for (x0, y0), (x1, y1) in zip(pts, pts[1:]))
    k, r = divmod(f - t0, n)
    u = r / n
    d = stride * (k + smooth(u))
    if d > total:
        return None
    x, y, fc = pt_on(pts, d)
    za = person_z(*pt_on(pts, stride * k)[:2])
    zb = person_z(*pt_on(pts, stride * (k + 1))[:2])
    z = za + (zb - za) * smooth(u) + H * 4 * u * (1 - u)
    q = max(0.0, 1 - 6 * min(u, 1 - u))
    return x, y, fc, z, (1 + 0.1 * q, 1 + 0.1 * q, 1 - 0.22 * q)


P_START, P2_START, W_START = 172, 186, 192
PATH_P = [(DOOR_X, 24), (DOOR_X, 12.2), (74, 12.2)]       # off the tram, onto the platform, along its front to the right, behind the lodge
PATH_W = [(69.5, 15.6), (DOOR_X, 15.6), (DOOR_X, 24)]     # out from behind the lodge along the platform's back, up into the doorway
BENCH = (20, 15, 3)                                       # "b" sits here: the bench's seat is at z 4..5, the figure's legs sink into it


def walkers_state(f):
    st = {"b": (*BENCH[:2], "+y", BENCH[2], (1.0, 1.0, 1.0 + 0.03 * math.sin(2 * math.pi * f / 96)))}
    st["p1"] = hop_state(PATH_P, P_START, f, "walk")
    st["p2"] = hop_state(PATH_P, P2_START, f, "walk")
    w = hop_state(PATH_W, W_START, f, "run")
    if w is not None and w[1] >= 23.5:
        w = None                                              # inside the tram
    st["w"] = w
    return st


def animate(f):
    """Pose the whole scene at frame f (0-based)."""
    xr = tram_x(f)
    hidden = xr <= -36 or xr >= SX
    if hidden:
        xr = X_IN                                 # parked in the same place at both ends of the loop (its glowing faces are in the light tree even when scaled away)
    for ob in ANIM["tram"]:
        show(ob, not hidden)
        ob.location.x = xr * V
    dy, dx = door_step(f)
    for k, ob in enumerate(ANIM["leaves"]):
        show(ob, not hidden)
        ob.location = ((xr + (-dx if k == 0 else dx)) * V, (20 + dy) * V, 0)
    for ob, rel, base in ANIM["tram_lights"]:
        x = xr * V + rel
        ob.location.x = x
        ob.data.energy = 0.0 if hidden else base * edge(x)
    # people
    st = walkers_state(f)
    for nm, poses in ANIM["walkers"].items():
        for ob in poses.values():
            show(ob, False)
        sp = st[nm]
        if sp is None:
            continue
        x, y, fc, z, scl = sp
        if x - 2 >= SX:
            continue
        ob = poses[fc]
        ob.scale = scl
        ob.location = (x * V, y * V, z * V)
    # crossing lamps
    a, b = blink(f)
    for on, off, j, lname in ANIM["lamps"]:
        lit = a if j == 0 else b
        show(on, lit); show(off, not lit)
        LIGHTS[lname].data.energy = 5.0 if lit else 0.0
    # windows
    for lit, dark, spans in ANIM.get("windows", []):
        on = any(a0 <= f < a1 for a0, a1 in spans)
        show(lit, on); show(dark, not on)
    # the one wind: trees lean, washing swings, petals drift
    for ob, pv, kind, amp, (px, py) in ANIM["sway"]:
        L = lean(f, px, py)
        gx, gy = particles.WIND_DIR
        if kind == "tree":
            ob.rotation_euler = (-amp * L * gy, amp * L * gx, 0.0)
        else:
            ob.rotation_euler = (amp * L, -0.3 * amp * L, 0.0)
    for sw in ANIM["swarms"]:
        sw.update(f)


def on_frame(scene, *_):
    animate(scene.frame_current - 1)


def timeline():
    """The events of the loop and the tram's speed, read from the functions and constants that pose the animation (frames 0-based, end
    exclusive). `period` is given for events that repeat (the crossing lamps flip every BLINK_HALF frames). Both the code panel
    (encode.SceneCodePanel) and the sound (sound.py) read this."""
    ev = []
    def add(name, a, b, period=None):
        ev.append({"name": name, "start": int(a), "end": int(b), **({"period": int(period)} if period else {})})
    add("blink_in", BLINK[0][0], BLINK[0][1], BLINK_HALF)
    add("tram_arrive", *ARRIVE)
    ch = [f for f in range(1, FRAMES) if door_step(f) != door_step(f - 1)]
    add("door_open", min(c for c in ch if c < DOOR_CLOSE), max(c for c in ch if c < DOOR_CLOSE) + 1)
    seen = {}
    for f in range(FRAMES):
        for nm, sp in walkers_state(f).items():
            if nm != "b" and sp is not None:
                seen.setdefault(nm, [f, f])[1] = f
    for nm in ("p1", "p2", "w"):
        add("walk_" + nm, seen[nm][0], seen[nm][1] + 1)
    add("door_close", min(c for c in ch if c >= DOOR_CLOSE), max(c for c in ch if c >= DOOR_CLOSE) + 1)
    add("tram_depart", *DEPART)
    add("blink_out", BLINK[1][0], BLINK[1][1], BLINK_HALF)
    for house, spans in WINDOWS.items():
        for a, b in spans:
            add(f"window_{house}", a, b)
    ev.sort(key=lambda e: (e["start"], e["name"]))
    xs = [tram_x(f) for f in range(FRAMES + 1)]
    return {"fps": FPS, "frames": FRAMES, "events": ev, "tram_x": xs[:-1],
            "tram_speed": [round(xs[f + 1] - xs[f], 6) for f in range(FRAMES)]}


def main():
    if "--timeline" in sys.argv:                  # the events and the tram's speed as json; nothing is built or rendered
        import json
        i = sys.argv.index("--timeline")
        with open(sys.argv[i + 1], "w") as fh:
            json.dump(timeline(), fh, indent=1)
        return
    a = args()
    sc = build()
    sc.cycles.seed = 0                            # the same noise pattern every frame, so still surfaces do not shimmer after denoising
    sc.cycles.use_animated_seed = False
    bpy.app.handlers.frame_change_pre.append(on_frame)
    animate(0)                                    # an animation render does not fire the handler for its first frame
    pix = int(a.size.split("x")[0]) == PX_W       # pixel-art size: the narrowest pixel filter, so a voxel edge is one hard pixel step
    kw = {"filter_width": 0.01} if pix else {}
    frames = os.environ.get("TRAM_FRAMES")
    if frames:
        import copy
        for fr in frames.split(","):
            b = copy.copy(a)
            b.frame, b.out = int(fr), os.path.join(a.out, f"{int(fr):04d}.png")
            render(sc, b, **kw)
    else:
        render(sc, a, **kw)


if __name__ == "__main__":
    main()
