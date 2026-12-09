"""1편 도입 시험: 어두운 바닥 위 3D 더블우드 병(실제 라벨 텍스처), 카메라가 천천히 돌며 라벨로 다가간다.

실행:
  ~/opt/blender-5.2.5-linux-x64/blender -b -P spirits/blender/hero_bottle.py -- \
      --profile spirits/blender/bottle_profile.json --label spirits/public/media/ep01/label-texture.jpg \
      --out /path/frame_ --frames 1-240 --samples 48
"""
import argparse
import json
import math
import sys

import bmesh
import bpy
from mathutils import Vector


def args():
    argv = sys.argv[sys.argv.index('--') + 1:]
    p = argparse.ArgumentParser()
    p.add_argument('--profile', required=True)
    p.add_argument('--label', required=True)
    p.add_argument('--out', required=True)
    p.add_argument('--frames', default='1-240')
    p.add_argument('--samples', type=int, default=48)
    p.add_argument('--size', default='1920x1080')
    p.add_argument('--stills', default='', help='쉼표로 나눈 프레임 번호만 정지 화면으로 렌더')
    return p.parse_args(argv)


HEIGHT = 3.0  # 병 높이(장면 단위)
SEG = 128

# 병 사진 속 위치(위 0 → 아래 1)
CORK_END = 0.075
LIQUID_TOP = 0.34
LABEL_TOP, LABEL_BOT = 0.497, 0.914
LABEL_ARC = math.radians(130)  # 앞면에 두르는 각도. 라벨 사진이 이미 휜 면이라 넓히면 끝이 두 번 휜다


def profile_at(prof, y):
    for a, b in zip(prof, prof[1:]):
        if a['y'] <= y <= b['y']:
            t = (y - a['y']) / max(1e-6, b['y'] - a['y'])
            return a['r'] + (b['r'] - a['r']) * t
    return prof[-1]['r']


def z_of(y):
    return HEIGHT * (1 - y)


def lathe(name, ring, close_top=False, close_bottom=False, mat=None):
    """ring: [(반지름, z)] 위에서 아래 순서. Z축 회전체."""
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    rows = []
    for i in range(SEG):
        a = 2 * math.pi * i / SEG
        rows.append([bm.verts.new((r * math.cos(a), r * math.sin(a), z)) for r, z in ring])
    for i in range(SEG):
        A, B = rows[i], rows[(i + 1) % SEG]
        for j in range(len(ring) - 1):
            bm.faces.new((A[j], A[j + 1], B[j + 1], B[j]))
    if close_top:
        bm.faces.new([rows[i][0] for i in range(SEG)][::-1])
    if close_bottom:
        bm.faces.new([rows[i][-1] for i in range(SEG)])
    bm.normal_update()
    bm.to_mesh(me)
    bm.free()
    for poly in me.polygons:
        poly.use_smooth = True
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    if mat:
        ob.data.materials.append(mat)
    return ob


def principled(name, **kw):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes['Principled BSDF']
    for k, v in kw.items():
        b.inputs[k].default_value = v
    return m


def label_material(path):
    m = bpy.data.materials.new('label')
    m.use_nodes = True
    nt = m.node_tree
    b = nt.nodes['Principled BSDF']
    b.inputs['Roughness'].default_value = 0.55
    tex = nt.nodes.new('ShaderNodeTexImage')
    tex.image = bpy.data.images.load(path)
    tex.extension = 'CLIP'
    nt.links.new(tex.outputs['Color'], b.inputs['Base Color'])
    return m


def build(o):
    prof = json.load(open(o.profile))['profile']
    R = lambda y: profile_at(prof, y) * HEIGHT

    # 유리(코르크 아래부터 바닥까지), 두께는 솔리디파이로
    ys = [CORK_END + (1 - CORK_END) * i / 160 for i in range(161)]
    glass = principled('glass', **{'Base Color': (0.95, 0.97, 0.96, 1), 'Roughness': 0.03, 'IOR': 1.47, 'Transmission Weight': 1.0})
    g = lathe('glass', [(R(y), z_of(y)) for y in ys], close_bottom=True, mat=glass)
    sol = g.modifiers.new('thick', 'SOLIDIFY')
    sol.thickness = 0.025

    # 위스키: 유리 안쪽, 액면부터 바닥까지
    whisky = principled('whisky', **{'Base Color': (0.55, 0.22, 0.05, 1), 'Roughness': 0.05, 'IOR': 1.36, 'Transmission Weight': 1.0})
    lys = [LIQUID_TOP + (0.985 - LIQUID_TOP) * i / 120 for i in range(121)]
    lathe('whisky', [(R(y) * 0.955, z_of(y)) for y in lys], close_top=True, close_bottom=True, mat=whisky)
    # 위스키 색이 유리 너머로 진하게 보이도록 볼륨 흡수를 더한다
    nt = whisky.node_tree
    vol = nt.nodes.new('ShaderNodeVolumeAbsorption')
    vol.inputs['Color'].default_value = (0.75, 0.35, 0.08, 1)
    vol.inputs['Density'].default_value = 2.2
    nt.links.new(vol.outputs['Volume'], nt.nodes['Material Output'].inputs['Volume'])

    # 코르크
    cork = principled('cork', **{'Base Color': (0.26, 0.16, 0.08, 1), 'Roughness': 0.9})
    cys = [CORK_END * i / 10 for i in range(11)]
    lathe('cork', [(R(y) * 1.02, z_of(y)) for y in cys], close_top=True, mat=cork)

    # 라벨: 앞면에 두르는 원통 조각, UV는 각도·높이
    me = bpy.data.meshes.new('label')
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new()
    nU, nV = 64, 40
    grid = []
    for j in range(nV + 1):
        y = LABEL_TOP + (LABEL_BOT - LABEL_TOP) * j / nV
        r = R(y) + 0.008
        row = []
        for i in range(nU + 1):
            a = -math.pi / 2 - LABEL_ARC / 2 + LABEL_ARC * i / nU  # 앞(-Y) 중심
            row.append(bm.verts.new((r * math.cos(a), r * math.sin(a), z_of(y))))
        grid.append(row)
    for j in range(nV):
        for i in range(nU):
            f = bm.faces.new((grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]))
            for loop, (ii, jj) in zip(f.loops, [(i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1)]):
                loop[uv].uv = (ii / nU, 1 - jj / nV)
    bm.normal_update()
    bm.to_mesh(me)
    bm.free()
    for poly in me.polygons:
        poly.use_smooth = True
    lab = bpy.data.objects.new('label', me)
    bpy.context.collection.objects.link(lab)
    lab.data.materials.append(label_material(o.label))

    # 바닥과 뒤 배경: 하나로 휘어진 무대(호리존트)
    stage = principled('stage', **{'Base Color': (0.035, 0.026, 0.02, 1), 'Roughness': 0.35})
    bpy.ops.mesh.primitive_plane_add(size=40, location=(0, 6, 0))
    floor = bpy.context.active_object
    floor.data.materials.append(stage)
    bpy.ops.mesh.primitive_plane_add(size=40, location=(0, 14, 10), rotation=(math.radians(90), 0, 0))
    bpy.context.active_object.data.materials.append(stage)

    # 조명: 왼쪽 앞 따뜻한 주광, 오른쪽 뒤 윤곽광 두 개, 위 약한 보조광
    def area(name, loc, energy, color, size, target=(0, 0, 1.4)):
        d = bpy.data.lights.new(name, 'AREA')
        d.energy, d.color, d.size = energy, color, size
        ob = bpy.data.objects.new(name, d)
        ob.location = loc
        ob.rotation_euler = (Vector(target) - Vector(loc)).to_track_quat('-Z', 'Y').to_euler()
        bpy.context.scene.collection.objects.link(ob)
    area('key', (-4.5, -4.0, 3.2), 520, (1.0, 0.78, 0.55), 2.5)
    area('rimL', (-2.2, 3.5, 2.6), 650, (1.0, 0.85, 0.65), 1.2)
    area('rimR', (2.4, 3.2, 2.4), 800, (1.0, 0.7, 0.45), 1.2)
    area('top', (0, -1.0, 6.5), 150, (1.0, 0.9, 0.8), 4.0)

    world = bpy.data.worlds.new('w')
    bpy.context.scene.world = world
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.01, 0.008, 0.006, 1)


def camera(frames):
    scene = bpy.context.scene
    cd = bpy.data.cameras.new('cam')
    cd.lens = 50
    cd.dof.use_dof = True
    cd.dof.aperture_fstop = 2.2
    cam = bpy.data.objects.new('cam', cd)
    scene.collection.objects.link(cam)
    scene.camera = cam
    tgt = bpy.data.objects.new('target', None)
    scene.collection.objects.link(tgt)
    track = cam.constraints.new('TRACK_TO')
    track.target = tgt
    cd.dof.focus_object = tgt
    label_z = z_of(0.70)
    keys = [
        (frames[0], -24, 8.2, 1.9, 1.45),
        (frames[1], 6, 4.0, label_z + 0.1, label_z),
    ]
    for f, ang, dist, h, tz in keys:
        a = math.radians(ang) - math.pi / 2
        cam.location = (dist * math.cos(a), dist * math.sin(a), h)
        cam.keyframe_insert('location', frame=f)
        tgt.location = (0, -0.3 * (1 if f == frames[1] else 0), tz)
        tgt.keyframe_insert('location', frame=f)


def configure(o, frames):
    s = bpy.context.scene
    w, h = (int(x) for x in o.size.split('x'))
    s.render.resolution_x, s.render.resolution_y = w, h
    s.render.fps = 30
    s.frame_start, s.frame_end = frames
    s.render.engine = 'CYCLES'
    prefs = bpy.context.preferences.addons['cycles'].preferences
    prefs.compute_device_type = 'OPTIX'
    prefs.get_devices()
    for d in prefs.devices:
        d.use = d.type == 'OPTIX'
    s.cycles.device = 'GPU'
    s.cycles.samples = o.samples
    s.cycles.use_denoising = True
    s.cycles.denoiser = 'OPTIX'
    s.cycles.max_bounces = 12
    s.cycles.transmission_bounces = 12
    s.view_settings.view_transform = 'AgX'
    s.view_settings.look = 'AgX - Medium High Contrast'
    s.render.image_settings.file_format = 'PNG'
    s.render.filepath = o.out


def main():
    o = args()
    frames = tuple(int(x) for x in o.frames.split('-'))
    bpy.ops.wm.read_factory_settings(use_empty=True)
    build(o)
    camera(frames)
    configure(o, frames)
    if o.stills:
        for f in (int(x) for x in o.stills.split(',')):
            bpy.context.scene.frame_set(f)
            bpy.context.scene.render.filepath = f'{o.out}{f:04d}.png'
            bpy.ops.render.render(write_still=True)
    else:
        bpy.ops.render.render(animation=True)


main()
