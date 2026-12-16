"""③ by Blender, S1b: a voxel diorama of a seaside hill town slice with a tram stop at its foot, at blue hour (a still, rendered as 3 identical frames).

blender -b -P blender/tram_stop.py -- --out <dir or png> [--frame N] [--samples S] [--size WxH] [--hdr <dir>] [--passes <dir>]
Same command line and outputs as lotus.py (display, --hdr luminance, --passes normal and object index).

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

FPS, FRAMES = 24, 3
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
lights = []                               # (name, world position) of the lamp heads, set while building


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
    t = kit.tram(open_door=1)
    to = (TX, 20, 0)
    put("tram_body", t["body"], to, "tram", pivot=to)
    put("tram_glass", t["glass"], to, "tram", pivot=to)
    put("tram_under", t["under"], to, "tram", pivot=to)
    put("tram_lights", t["light"], to, "tram", pivot=to, jitter=0)
    put("tram_pantograph", t["pantograph"], to, "tram", pivot=to)
    for k, d in enumerate(t["doors"]):
        put(f"tram_door{k}", d, to, "tram", pivot=to)

    # people: two wait at the platform's far end beyond the tram's nose, one at its near end; nobody stands in front of the tram's side
    pA = kit.person("coat_navy", "pants_d", "hair_k", "skin1", extra="hat", long_coat=True)
    pB = kit.person("coat_mus", "pants_t", "hair_b", "skin3", extra="bag")
    pC = kit.person("coat_red", "pants_b", "hair_y", "skin2", pose="step", extra="pack").rot90(2)
    put("person_a", pA, (52, 13, 2), "people")
    put("person_b", pB, (55, 14, 2), "people")
    put("person_c", pC, (8, 15, 2), "people")

    # lamps, signals, poles, wires
    for i, (x, y, z) in enumerate([(12, 13, 2), (57, 13, 2), (36, 5, 0)] + [(39, TER[i][0] + 3, TER[i][2]) for i in range(3)]):
        lg, head = kit.lamp_post(11 if i < 3 else 9)
        put(f"lamp{i}", lg, (x - 1, y - 1, z), "poles")
        lights.append((f"lamp{i}", ((x - 1 + head[0]) * V, (y - 1 + head[1]) * V, (z + head[2] - 0.5) * V)))
    for i, x in enumerate((57, 67)):
        sg, head = kit.signal(14)
        put(f"signal{i}", sg, (x - 1, 15, 0), "poles")
        lights.append((f"signal{i}", ((x - 1 + head[0]) * V, (15 + head[1]) * V, head[2] * V)))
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
    tr, _ = kit.cherry(seed=4, R=9, trunk_h=9)
    put("cherry", tr, (0, TER[0][0] - 1, TER[0][2]), "tree")
    tr2, _ = kit.cherry(seed=9, R=7, trunk_h=7)
    put("cherry2", tr2, (SX - 24, TER[2][0] - 4, TER[2][2]), "tree")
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
            h = kit.house(w, d, wh, rh, rnd.choice(walls), rnd.choice(roofs), seed=seed, two_floors=two,
                          door_x=rnd.randint(2, max(2, w - 5)) if row < 2 else None, lit_p=0.62)
            put(f"house{row}_{x}", h, (x, yh - 1, z), "houses")
            used.append((x - 1, x + w + 1))
            if two and balconies < 4 and row > 0 and rnd.random() < 0.6:
                balconies += 1
                put(f"balcony{row}_{x}", kit.balcony(7, True, seed), (x + 1 + (w - 7) // 2, yh - 2, z + wh - 5), "houses")
            x += w + rnd.choice([0, 1])
        for k, bx in enumerate(range(2, SX - 8, 9)):             # the open strip in front of the houses: trees, washing, beds
            if row == 0 and bx < 24 or row == 2 and bx >= SX - 24 or row == 3 and bx < 15:
                continue
            if any(a < bx + 7 and bx < b for a, b in used) or LANE[0] - 3 <= bx < LANE[1] + 3 or (row == 0 and LANE2[0] - 3 <= bx < LANE2[1] + 1):
                continue
            kind = (k + row) % 3
            if kind == 0:
                put(f"tree{row}_{bx}", kit.bush(6, 6, 5 + k % 3, 40 + k + row * 9), (bx, y0 + PATH + 1 + k % 2, z), "tree")
            elif kind == 1:
                put(f"laundry{row}_{bx}", kit.laundry(7, 70 + k + row), (bx, y0 + PATH + 2, z), "props")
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
    put("bin", kit.bin_(), (50, 15, 2), "props")
    put("stopsign", kit.stop_sign(), (7, 16, 2), "props")
    put("crates", kit.crates(), (40, 8, 0), "props")
    put("pots", kit.pots(3), (12, 3, 0), "props")
    put("pots2", kit.pots(2, 5), (48, 6, 0), "props")
    put("cat", kit.cat(), (TX + 25, 14, 2), "props")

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
        point(sc, name, pos, LAMP_W if lamp else 8.0, (1.0, 0.72, 0.42) if lamp else (1.0, 0.2, 0.1), 0.04)
    # the vending machine, the tram's windows, door and headlight, and the lit houses light their surroundings
    point(sc, "vending_glow", (0.95, 1.25, 0.55), 10.0, (0.7, 0.85, 1.0))
    point(sc, "headlight", ((TX + 36) * V + 0.3, 2.35, 0.55), 14.0, (1.0, 0.9, 0.7))
    for i, dx in enumerate((8, 20, 31)):
        point(sc, f"tram_glow{i}", ((TX + dx) * V, 1.65, 0.7), 9.0 if i == 1 else 6.0, (1.0, 0.72, 0.38))
    for row, (y0, y1, z) in enumerate(TER):
        for i, x in enumerate((14, 50)):
            point(sc, f"house_glow{row}{i}", (x * V, (y0 + 2) * V, (z + 5) * V), 7.0, (1.0, 0.72, 0.42))


if __name__ == "__main__":
    a = args()
    sc = build()
    if int(a.size.split("x")[0]) == PX_W:         # pixel-art size: the narrowest pixel filter, so a voxel edge is one hard pixel step
        render(sc, a, filter_width=0.01)
    else:
        render(sc, a)
