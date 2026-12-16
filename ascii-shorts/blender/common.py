"""Scene-independent Blender pieces shared by lotus.py and the diorama scenes: the command line,
the compositor's extra outputs (HDR luminance L, normal N, object index I, camera.json), the Cycles
render set-up, look_at and a flat material.

--hdr writes each frame's scene-linear luminance before AgX as 16-bit grayscale PNG scaled by
1/HDR_SCALE; --passes writes N<frame>.png (world normal * 0.5 + 0.5), I<frame>.png (object index /
65535) and camera.json (see lotus.py)."""
import argparse, sys
import bpy

HDR_SCALE = 8.0                        # --hdr PNG value 1.0 = this linear luminance


def args():
    a = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    p = argparse.ArgumentParser()
    p.add_argument("--out", required=True)
    p.add_argument("--frame", type=int)
    p.add_argument("--samples", type=int, default=40)
    p.add_argument("--size", default="540x720")
    p.add_argument("--hdr")
    p.add_argument("--passes")
    return p.parse_args(a)


def flat_material(name, color, rough=0.5, emit=0.0):
    m = bpy.data.materials.new(name)
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Roughness"].default_value = rough
    if emit:
        b.inputs["Emission Color"].default_value = (*color, 1)
        b.inputs["Emission Strength"].default_value = emit
    return m


def look_at(ob, target):
    import mathutils
    d = mathutils.Vector(target) - ob.location
    ob.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()


def file_output(g, directory, mode, depth, kind, name):
    """A File Output node saving one image per frame without the view transform (save_as_render
    off), as <name><frame>.png."""
    fo = g.nodes.new("CompositorNodeOutputFile")
    fo.directory, fo.file_name, fo.save_as_render = directory, "", False
    fo.format.media_type = "IMAGE"
    fo.format.file_format, fo.format.color_mode, fo.format.color_depth = "PNG", mode, depth
    fo.file_output_items.new(kind, name)
    return fo


def compositor(sc, hdr, passes):
    """The display image passes through unchanged; File Output nodes also save the linear
    luminance (hdr) and the surface normal (passes) for the renderer."""
    g = bpy.data.node_groups.new("comp", "CompositorNodeTree")
    sc.compositing_node_group = g
    rl = g.nodes.new("CompositorNodeRLayers")
    out = g.nodes.new("NodeGroupOutput")
    g.interface.new_socket("Image", in_out="OUTPUT", socket_type="NodeSocketColor")
    g.links.new(rl.outputs["Image"], out.inputs[0])
    if hdr:
        bw = g.nodes.new("CompositorNodeRGBToBW")
        k = g.nodes.new("ShaderNodeMath"); k.operation = "MULTIPLY"; k.inputs[1].default_value = 1 / HDR_SCALE
        fo = file_output(g, hdr, "BW", "16", "FLOAT", "L")
        g.links.new(rl.outputs["Image"], bw.inputs[0]); g.links.new(bw.outputs[0], k.inputs[0])
        g.links.new(k.outputs[0], fo.inputs[0])
    if passes:
        sc.view_layers[0].use_pass_normal = True
        sc.view_layers[0].use_pass_object_index = True
        k = g.nodes.new("ShaderNodeMath"); k.operation = "MULTIPLY"; k.inputs[1].default_value = 1 / 65535
        fi = file_output(g, passes, "BW", "16", "FLOAT", "I")
        g.links.new(rl.outputs["Object Index"], k.inputs[0]); g.links.new(k.outputs[0], fi.inputs[0])
        enc = g.nodes.new("ShaderNodeVectorMath"); enc.operation = "MULTIPLY_ADD"
        enc.inputs[1].default_value = enc.inputs[2].default_value = (0.5, 0.5, 0.5)
        fo = file_output(g, passes, "RGB", "8", "RGBA", "N")
        g.links.new(rl.outputs["Normal"], enc.inputs[0]); g.links.new(enc.outputs[0], fo.inputs[0])
        import json, os
        os.makedirs(passes, exist_ok=True)
        rot = sc.camera.rotation_euler.to_matrix()      # matrix_world is not evaluated before the render
        with open(os.path.join(passes, "camera.json"), "w") as fh:
            json.dump({"rotation": [list(r) for r in rot]}, fh)


def render(sc, a, denoise=True, filter_width=None):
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
    sc.cycles.use_denoising = denoise
    sc.cycles.denoiser = "OPTIX"
    if filter_width:
        sc.cycles.filter_width = filter_width
    sc.view_settings.view_transform = "AgX"
    r.image_settings.file_format = "PNG"
    r.use_persistent_data = True       # keep the scene on the GPU between frames
    if a.hdr or a.passes:
        compositor(sc, a.hdr, a.passes)
    if a.frame:
        sc.frame_set(a.frame)
        r.filepath = a.out
        bpy.ops.render.render(write_still=True)
    else:
        r.filepath = a.out.rstrip("/") + "/####"
        bpy.ops.render.render(animation=True)
