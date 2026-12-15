"""③ by Blender: a procedural lotus that blooms and turns in a dark room, lit by its own heart.

blender -b -P blender/lotus.py -- --out <dir or png> [--frame N] [--samples S] [--size WxH] [--hdr <dir>]
--frame renders one still; without it, every frame of the 30 s clip goes to <dir>/####.png.
--hdr also writes each frame's scene-linear luminance, before AgX, as 16-bit grayscale PNG scaled
by 1/HDR_SCALE: the light past white that the display image clips, for the renderer's glow.

Petals are cupped meshes on hinges: each petal's hinge angle is the bloom, so no petal can appear
or vanish. Outer rings open first. The whole flower turns on its stem from the start of the bloom.
"""
import argparse, math, sys
import bpy, bmesh

FPS, SECONDS = 24, 30
HDR_SCALE = 8.0                        # --hdr PNG value 1.0 = this linear luminance (the heart peaks near 4)
BUD_END, BLOOM_END = 4.0, 16.0         # seconds: the bud holds, then opens slowly until BLOOM_END
SPIN_DEG_PER_S = 9.0                   # turning speed from the start of the bloom
# The flower's own light: a lantern in the heart (pod, stamens and a small point light that shines
# through the petals). Its story over 30 s: dark, an ember in the bud, growing with the bloom to its
# peak when the flower is open, spreading outward ring by ring, then settling into an afterglow
# that breathes while the flower turns.
HEART_W, POD_EMIT, STAMEN_EMIT = 2.2, 6.0, 9.0
GLOW_BUD, PEAK, AFTER = 0.15, 1.6, 1.0  # light level in the bud, at the peak, in the afterglow
SPREAD = 2.0                           # s between rings as the light spreads outward
SETTLE_T, SETTLE_S = 22.0, 3.0         # the afterglow starts settling here, over this long
BREATH_S, BREATH = 6.0, 0.12
UNDER_W = 4.0                          # soft bounce light from below
# heart color: deep red ember, warm white at the peak, warm orange in the afterglow
EMBER, WHITE, WARM = (1.0, 0.32, 0.18), (1.0, 0.88, 0.70), (1.0, 0.62, 0.32)
# petal colors by ring, outside in (base, middle, tip): deep red outside, orange, warm white inside;
# each ring's base also holds light (warm emission fading toward the tip, "seep")
RING_COLORS = [
    ((0.30, 0.01, 0.05), (0.52, 0.03, 0.09), (0.42, 0.02, 0.11)),
    ((0.78, 0.20, 0.07), (0.80, 0.18, 0.22), (0.72, 0.13, 0.28)),
    ((1.00, 0.72, 0.48), (0.98, 0.55, 0.52), (0.92, 0.44, 0.52)),
]
SEEP_COLORS = [(1.0, 0.40, 0.18), (1.0, 0.55, 0.25), (1.0, 0.85, 0.62)]
SEEP_EMIT = [0.5, 0.9, 1.4]

# rings from outside in: count, length, width, cup, base radius, height, closed angle, open angle, delay (s)
RINGS = [
    (10, 0.25, 0.075, 0.030, 0.046, 0.000, -11, 80, 0.0),
    (8, 0.23, 0.070, 0.032, 0.040, 0.008, -10, 58, 2.0),
    (6, 0.20, 0.062, 0.034, 0.034, 0.016, -9, 34, 4.0),
]


def args():
    a = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--out", required=True)
    p.add_argument("--frame", type=int)
    p.add_argument("--samples", type=int, default=40)
    p.add_argument("--size", default="540x720")
    p.add_argument("--hdr")
    return p.parse_args(a)


def petal_mesh(name, L, W, cup):
    """A petal standing up along +Z from its base at the origin, its face toward -Y (the flower's
    center): broad and boat-shaped, widest past the middle, a short point at the tip, edges curling
    toward the center."""
    nu, nv = 24, 12
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new()
    grid = []
    for i in range(nu + 1):
        u = i / nu
        w = W * u ** 0.6 * (1 - u) ** 0.45 / 0.488
        row = []
        for j in range(nv + 1):
            v = j / nv * 2 - 1
            x = v * w
            y = -cup * v * v * math.sin(math.pi * min(u, 0.98)) ** 0.5 - 0.04 * L * math.sin(math.pi * u)
            row.append(bm.verts.new((x, y, u * L)))
        grid.append(row)
    for i in range(nu):
        for j in range(nv):
            f = bm.faces.new((grid[i][j], grid[i][j + 1], grid[i + 1][j + 1], grid[i + 1][j]))
            for loop, (a, b) in zip(f.loops, ((i, j), (i, j + 1), (i + 1, j + 1), (i + 1, j))):
                loop[uv].uv = (a / nu, b / nv)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me); bm.free()
    for p in me.polygons:
        p.use_smooth = True
    return me


def petal_material(r):
    """Ring r's petal: its own color gradient along the petal, light passing through the thin petal,
    and warm light held at the base fading toward the tip. The value node "seep" (0..1 over time)
    raises both the light passing through and the light held at the base."""
    m = bpy.data.materials.new(f"petal{r}")
    nt = m.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    tc = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    nt.links.new(tc.outputs["UV"], sep.inputs[0])
    nt.links.new(sep.outputs["X"], ramp.inputs["Fac"])        # X: from the base (0) to the tip (1)
    base, mid, tip = RING_COLORS[r]
    cr = ramp.color_ramp
    cr.elements[0].position, cr.elements[0].color = 0.0, (*base, 1)
    cr.elements[1].position, cr.elements[1].color = 0.55, (*mid, 1)
    e = cr.elements.new(1.0); e.color = (*tip, 1)
    nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Subsurface Weight"].default_value = 0.35
    bsdf.inputs["Roughness"].default_value = 0.45
    bsdf.inputs["Sheen Weight"].default_value = 0.3
    seep = nt.nodes.new("ShaderNodeValue"); seep.name = "seep"
    # light passing through: the translucent share grows from 0.3 to 0.6 with the seep
    tr = nt.nodes.new("ShaderNodeBsdfTranslucent")
    nt.links.new(ramp.outputs["Color"], tr.inputs["Color"])
    fac = nt.nodes.new("ShaderNodeMath"); fac.operation = "MULTIPLY_ADD"
    fac.inputs[1].default_value, fac.inputs[2].default_value = 0.3, 0.3
    nt.links.new(seep.outputs[0], fac.inputs[0])
    mix = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(fac.outputs[0], mix.inputs["Fac"])
    nt.links.new(bsdf.outputs[0], mix.inputs[1])
    nt.links.new(tr.outputs[0], mix.inputs[2])
    # light held at the base: (1 - x)^2 x seep x strength
    inv = nt.nodes.new("ShaderNodeMath"); inv.operation = "SUBTRACT"; inv.inputs[0].default_value = 1.0
    nt.links.new(sep.outputs["X"], inv.inputs[1])
    sq = nt.nodes.new("ShaderNodeMath"); sq.operation = "POWER"; sq.inputs[1].default_value = 2.0
    nt.links.new(inv.outputs[0], sq.inputs[0])
    mul = nt.nodes.new("ShaderNodeMath"); mul.operation = "MULTIPLY"
    nt.links.new(sq.outputs[0], mul.inputs[0]); nt.links.new(seep.outputs[0], mul.inputs[1])
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = (*SEEP_COLORS[r], 1)
    k = nt.nodes.new("ShaderNodeMath"); k.operation = "MULTIPLY"; k.inputs[1].default_value = SEEP_EMIT[r]
    nt.links.new(mul.outputs[0], k.inputs[0]); nt.links.new(k.outputs[0], em.inputs["Strength"])
    add = nt.nodes.new("ShaderNodeAddShader")
    nt.links.new(mix.outputs[0], add.inputs[0]); nt.links.new(em.outputs[0], add.inputs[1])
    nt.links.new(add.outputs[0], nt.nodes["Material Output"].inputs["Surface"])
    return m


def flat_material(name, color, rough=0.5, emit=0.0):
    m = bpy.data.materials.new(name)
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Roughness"].default_value = rough
    if emit:
        b.inputs["Emission Color"].default_value = (*color, 1)
        b.inputs["Emission Strength"].default_value = emit
    return m


def glow(t):
    """The heart's light level: an ember in the bud, growing with the bloom to PEAK, held while the
    light spreads, then settling to AFTER and breathing."""
    g = GLOW_BUD * ease(t / 1.0) + (PEAK - GLOW_BUD) * ease((t - BUD_END) / (BLOOM_END - BUD_END))
    return (g - (PEAK - AFTER) * settle(t)) * breath(t)


def settle(t):
    return ease((t - SETTLE_T) / SETTLE_S)


def breath(t):
    return 1 + BREATH * math.sin(2 * math.pi * max(t - SETTLE_T, 0) / BREATH_S)


def seep(t, r):
    """How much light ring r holds: it grows with the bloom and reaches the inner ring first, the
    outer ring SPREAD seconds per ring later, then settles with the afterglow."""
    grow = ease((t - BUD_END) / (BLOOM_END + SPREAD * (len(RINGS) - 1 - r) - BUD_END))
    return grow * (1 - (1 - AFTER / PEAK) * settle(t)) * breath(t)


def heart_color(t):
    a = ease((t - BUD_END) / (BLOOM_END - BUD_END))
    c = [e + (w - e) * a for e, w in zip(EMBER, WHITE)]
    return [x + (w - x) * settle(t) for x, w in zip(c, WARM)]


def keyframe_glow(socket, peak, curve=glow):
    for t in [x * 0.25 for x in range(int(SECONDS / 0.25) + 1)]:
        socket.default_value = peak * curve(t)
        socket.keyframe_insert("default_value", frame=1 + t * FPS)


def ease(x):
    x = min(max(x, 0.0), 1.0)
    return x * x * (3 - 2 * x)


def build():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.fps = FPS
    sc.frame_start, sc.frame_end = 1, FPS * SECONDS

    root = bpy.data.objects.new("flower", None)
    sc.collection.objects.link(root)
    root.location = (0, 0, 0.0)
    for r, (n, L, W, cup, r0, h0, closed, opened, delay) in enumerate(RINGS):
        me = petal_mesh(f"petal{r}", L, W, cup)
        pm = petal_material(r)
        me.materials.append(pm)
        keyframe_glow(pm.node_tree.nodes["seep"].outputs[0], 1.0, lambda t, r=r: seep(t, r))
        for k in range(n):
            yaw = bpy.data.objects.new(f"yaw{r}_{k}", None)
            yaw.parent = root
            yaw.rotation_euler = (0, 0, 2 * math.pi * (k + 0.5 * r) / n)
            hinge = bpy.data.objects.new(f"hinge{r}_{k}", None)
            hinge.parent = yaw
            hinge.location = (0, r0, h0)
            ob = bpy.data.objects.new(f"petal{r}_{k}", me)
            ob.parent = hinge
            sub = ob.modifiers.new("sub", "SUBSURF"); sub.levels = sub.render_levels = 2
            sol = ob.modifiers.new("solid", "SOLIDIFY"); sol.thickness = 0.002
            for o in (yaw, hinge, ob):
                sc.collection.objects.link(o)
            # the bloom: tilt outward (negative X rotation) from closed to open, outer rings first,
            # each petal a little apart from its neighbours
            jitter = (k * 0.37) % 1 * 1.0
            t0 = BUD_END + delay + jitter
            t1 = BLOOM_END - (len(RINGS) - 1 - r) * 0.6
            for t in [x * 0.25 for x in range(int(SECONDS / 0.25) + 1)]:
                a = closed + (opened - closed) * ease((t - t0) / max(t1 - t0, 0.1))
                hinge.rotation_euler = (-math.radians(a), 0, 0)
                hinge.keyframe_insert("rotation_euler", index=0, frame=1 + t * FPS)

    # seed pod, stamens, stem
    bpy.ops.mesh.primitive_cylinder_add(radius=0.024, depth=0.045, location=(0, 0, 0.045), vertices=48)
    pod = bpy.context.object; pod.parent = root
    bev = pod.modifiers.new("bev", "BEVEL"); bev.width = 0.006; bev.segments = 4
    podm = flat_material("pod", (0.85, 0.75, 0.15), 0.6, emit=POD_EMIT)
    pod.data.materials.append(podm)
    keyframe_glow(podm.node_tree.nodes["Principled BSDF"].inputs["Emission Strength"], POD_EMIT)
    for k in range(9):
        a = 2 * math.pi * k / 9
        rr = 0.013 if k else 0.0
        bpy.ops.mesh.primitive_uv_sphere_add(radius=0.004, location=(rr * math.cos(a), rr * math.sin(a), 0.067))
        s = bpy.context.object; s.parent = root
        s.data.materials.append(flat_material("seed", (0.35, 0.45, 0.08), 0.5))
    stamen = flat_material("stamen", (1.0, 0.7, 0.15), 0.4, emit=STAMEN_EMIT)
    keyframe_glow(stamen.node_tree.nodes["Principled BSDF"].inputs["Emission Strength"], STAMEN_EMIT)
    heart = bpy.data.lights.new("heart", "POINT")
    heart.color, heart.shadow_soft_size = (1.0, 0.72, 0.4), 0.01
    heart_ob = bpy.data.objects.new("heart", heart)
    sc.collection.objects.link(heart_ob)
    heart_ob.parent = root
    heart_ob.location = (0, 0, 0.08)
    for t in [x * 0.25 for x in range(int(SECONDS / 0.25) + 1)]:
        heart.energy = HEART_W * glow(t)
        heart.keyframe_insert("energy", frame=1 + t * FPS)
        heart.color = heart_color(t)
        heart.keyframe_insert("color", frame=1 + t * FPS)
    for k in range(40):
        a = 2 * math.pi * k / 40
        bpy.ops.mesh.primitive_cylinder_add(radius=0.0012, depth=0.045, vertices=6,
                                            location=(0.029 * math.cos(a), 0.029 * math.sin(a), 0.045),
                                            rotation=(-0.35 * math.sin(a), 0.35 * math.cos(a), 0))
        s = bpy.context.object; s.parent = root; s.data.materials.append(stamen)
    bpy.ops.mesh.primitive_cylinder_add(radius=0.008, depth=1.2, location=(0, 0, -0.6), vertices=16)
    stem = bpy.context.object
    stem.data.materials.append(flat_material("stem", (0.25, 0.55, 0.15), 0.6, emit=0.18))

    # turning: slowly from the start of the bloom, then steadily
    for f, deg in ((1, 0), (1 + BUD_END * FPS, 0), (1 + SECONDS * FPS, SPIN_DEG_PER_S * (SECONDS - BUD_END))):
        root.rotation_euler = (0, 0, math.radians(deg))
        root.keyframe_insert("rotation_euler", index=2, frame=f)

    # a faint cool rim from behind on the right, so the stem and the petal edges read against the dark
    rim = bpy.data.lights.new("rim", "AREA")
    rim.energy, rim.size, rim.color = 6, 0.6, (0.75, 0.82, 1.0)
    rim_ob = bpy.data.objects.new("rim", rim)
    sc.collection.objects.link(rim_ob)
    rim_ob.location = (0.7, 0.9, 0.2)
    look_at(rim_ob, (0, 0, -0.05))

    # soft indirect light from below, a faint bounce
    under = bpy.data.lights.new("under", "AREA")
    under.energy, under.size, under.color = UNDER_W, 0.8, (1.0, 0.72, 0.7)
    under_ob = bpy.data.objects.new("under", under)
    sc.collection.objects.link(under_ob)
    under_ob.location = (0, -0.25, -0.45)
    look_at(under_ob, (0, 0, 0.08))
    under_ob.visible_camera = False
    # the stem stands right over it and would turn into a bright bar: leave it to the rim light
    unlit = bpy.data.collections.new("not_lit_from_below")
    unlit.objects.link(stem)
    under_ob.light_linking.receiver_collection = unlit
    unlit.collection_objects[0].light_linking.link_state = "EXCLUDE"

    world = bpy.data.worlds.new("dark"); sc.world = world
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.0
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    sc.collection.objects.link(cam); sc.camera = cam
    cam.data.lens = 55
    cam.location = (0, -1.5, 0.62)
    look_at(cam, (0, 0, 0.12))
    return sc


def look_at(ob, target):
    import mathutils
    d = mathutils.Vector(target) - ob.location
    ob.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()


def hdr_output(sc, directory):
    """Compositor: the display image passes through unchanged; a File Output node also saves the
    linear luminance without the view transform (save_as_render off), as L<frame>.png."""
    g = bpy.data.node_groups.new("comp", "CompositorNodeTree")
    sc.compositing_node_group = g
    rl = g.nodes.new("CompositorNodeRLayers")
    bw = g.nodes.new("CompositorNodeRGBToBW")
    k = g.nodes.new("ShaderNodeMath"); k.operation = "MULTIPLY"; k.inputs[1].default_value = 1 / HDR_SCALE
    fo = g.nodes.new("CompositorNodeOutputFile")
    fo.directory, fo.file_name, fo.save_as_render = directory, "", False
    fo.format.media_type = "IMAGE"
    fo.format.file_format, fo.format.color_mode, fo.format.color_depth = "PNG", "BW", "16"
    fo.file_output_items.new("FLOAT", "L")
    out = g.nodes.new("NodeGroupOutput")
    g.interface.new_socket("Image", in_out="OUTPUT", socket_type="NodeSocketColor")
    g.links.new(rl.outputs["Image"], bw.inputs[0]); g.links.new(bw.outputs[0], k.inputs[0])
    g.links.new(k.outputs[0], fo.inputs[0]); g.links.new(rl.outputs["Image"], out.inputs[0])


def render(sc, a):
    w, h = (int(x) for x in a.size.split("x"))
    r = sc.render
    r.engine = "CYCLES"
    r.resolution_x, r.resolution_y, r.resolution_percentage = w, h, 100
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = "OPTIX"
    prefs.get_devices()
    for d in prefs.devices:
        d.use = d.type == "OPTIX"
    sc.cycles.device = "GPU"
    sc.cycles.samples = a.samples
    sc.cycles.use_denoising = True
    sc.cycles.denoiser = "OPTIX"
    sc.view_settings.view_transform = "AgX"
    r.image_settings.file_format = "PNG"
    r.use_persistent_data = True       # keep the scene on the GPU between frames
    if a.hdr:
        hdr_output(sc, a.hdr)
    if a.frame:
        sc.frame_set(a.frame)
        r.filepath = a.out
        bpy.ops.render.render(write_still=True)
    else:
        r.filepath = a.out.rstrip("/") + "/####"
        bpy.ops.render.render(animation=True)


if __name__ == "__main__":
    a = args()
    render(build(), a)
