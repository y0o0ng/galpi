"""③ by Blender: a procedural lotus that blooms and turns in a dark room, lit by one shaft of light.

blender -b -P blender/lotus.py -- --out <dir or png> [--frame N] [--samples S] [--size WxH]
--frame renders one still; without it, every frame of the 30 s clip goes to <dir>/####.png.

Petals are cupped meshes on hinges: each petal's hinge angle is the bloom, so no petal can appear
or vanish. Outer rings open first. The whole flower turns on its stem after the bloom.
"""
import argparse, math, sys
import bpy, bmesh

FPS, SECONDS = 24, 30
BUD_END, BLOOM_END = 1.5, 9.0          # seconds: the bud holds, then opens until BLOOM_END
SPIN_DEG_PER_S = 9.0                   # turning speed after (and a little during) the bloom
# the flower's own light: a lantern in the heart (pod, stamens, a small point light that shines
# through the inner petals) and a faint glow on the petal edges. Off in the bud, it rises with the
# bloom and then breathes slowly.
HEART_W, POD_EMIT, STAMEN_EMIT, EDGE_EMIT = 2.2, 6.0, 9.0, 0.0
GLOW_BUD = 0.15                        # the bud already holds a faint lantern
UNDER_W = 4.0                          # soft bounce light from below
# the light's story: dark, an ember in the bud, a flare as the petals part, then it settles and
# breathes. The heart's color follows: deep red ember, gold at the flare, warm orange after.
FLARE_T, FLARE_W, FLARE = 6.5, 0.8, 0.7
EMBER, GOLD, WARM = (1.0, 0.32, 0.18), (1.0, 0.85, 0.5), (1.0, 0.66, 0.36)
BREATH_S, BREATH = 6.0, 0.15

# rings from outside in: count, length, width, cup, base radius, height, closed angle, open angle, delay (s)
RINGS = [
    (10, 0.25, 0.075, 0.030, 0.046, 0.000, -11, 80, 0.0),
    (8, 0.23, 0.070, 0.032, 0.040, 0.008, -10, 58, 1.2),
    (6, 0.20, 0.062, 0.034, 0.034, 0.016, -9, 34, 2.4),
]


def args():
    a = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--out", required=True)
    p.add_argument("--frame", type=int)
    p.add_argument("--samples", type=int, default=40)
    p.add_argument("--size", default="540x720")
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


def petal_material():
    m = bpy.data.materials.new("petal")
    nt = m.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    tc = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    nt.links.new(tc.outputs["UV"], sep.inputs[0])
    nt.links.new(sep.outputs["X"], ramp.inputs["Fac"])
    cr = ramp.color_ramp
    cr.elements[0].position, cr.elements[0].color = 0.0, (0.40, 0.01, 0.15, 1)     # deep magenta base
    cr.elements[1].position, cr.elements[1].color = 0.55, (0.82, 0.20, 0.42, 1)    # pink
    e = cr.elements.new(0.85); e.color = (0.95, 0.62, 0.74, 1)                      # pearl pink
    e = cr.elements.new(1.0); e.color = (0.88, 0.16, 0.42, 1)                        # pink tip
    nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Subsurface Weight"].default_value = 0.35
    bsdf.inputs["Roughness"].default_value = 0.45
    bsdf.inputs["Sheen Weight"].default_value = 0.3
    # light passing through the thin petal: mix in a translucent shader
    tr = nt.nodes.new("ShaderNodeBsdfTranslucent")
    nt.links.new(ramp.outputs["Color"], tr.inputs["Color"])
    mix = nt.nodes.new("ShaderNodeMixShader")
    mix.inputs["Fac"].default_value = 0.35
    out = nt.nodes["Material Output"]
    nt.links.new(bsdf.outputs[0], mix.inputs[1])
    nt.links.new(tr.outputs[0], mix.inputs[2])
    # the edges turned away from the camera glow faintly; "edge_glow" carries the strength over time
    lw = nt.nodes.new("ShaderNodeLayerWeight"); lw.inputs["Blend"].default_value = 0.35
    er = nt.nodes.new("ShaderNodeMapRange")
    er.inputs["From Min"].default_value, er.inputs["From Max"].default_value = 0.55, 1.0
    nt.links.new(lw.outputs["Facing"], er.inputs["Value"])
    k = nt.nodes.new("ShaderNodeValue"); k.name = "edge_glow"
    mul = nt.nodes.new("ShaderNodeMath"); mul.operation = "MULTIPLY"
    nt.links.new(er.outputs["Result"], mul.inputs[0]); nt.links.new(k.outputs[0], mul.inputs[1])
    em = nt.nodes.new("ShaderNodeEmission"); em.inputs["Color"].default_value = (1.0, 0.5, 0.68, 1)
    nt.links.new(mul.outputs[0], em.inputs["Strength"])
    add = nt.nodes.new("ShaderNodeAddShader")
    nt.links.new(mix.outputs[0], add.inputs[0]); nt.links.new(em.outputs[0], add.inputs[1])
    nt.links.new(add.outputs[0], out.inputs["Surface"])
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
    """Dark at the start, an ember in the bud, rising with the bloom to a flare, settling to 1
    and breathing around it."""
    rise = GLOW_BUD * ease(t / 1.0) + (1 - GLOW_BUD) * ease((t - BUD_END) / (FLARE_T - BUD_END))
    return (rise + flare(t) * FLARE) * (1 + BREATH * math.sin(2 * math.pi * max(t - BLOOM_END, 0) / BREATH_S))


def flare(t):
    return math.exp(-0.5 * ((t - FLARE_T) / FLARE_W) ** 2)


def heart_color(t):
    a = ease((t - BUD_END) / (FLARE_T - BUD_END))
    base = [e + (w - e) * a for e, w in zip(EMBER, WARM)]
    f = flare(t)
    return [b + (g - b) * f for b, g in zip(base, GOLD)]


def keyframe_glow(socket, peak):
    for t in [x * 0.25 for x in range(int(SECONDS / 0.25) + 1)]:
        socket.default_value = peak * glow(t)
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
    pm = petal_material()
    for r, (n, L, W, cup, r0, h0, closed, opened, delay) in enumerate(RINGS):
        me = petal_mesh(f"petal{r}", L, W, cup)
        me.materials.append(pm)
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
            jitter = (k * 0.37) % 1 * 0.6
            t0 = BUD_END + delay + jitter
            t1 = BLOOM_END - (len(RINGS) - 1 - r) * 0.4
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
    keyframe_glow(pm.node_tree.nodes["edge_glow"].outputs[0], EDGE_EMIT)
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
