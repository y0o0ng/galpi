"""Voxel grids and their meshes.

A Grid is a numpy uint8 array (x, y, z): 0 is empty, anything else a palette index. `mesh_object`
turns one into a single Blender mesh with only the faces that are exposed to empty space, flat
shaded; each face carries its colour (and an emission strength) as face attributes that the part's
one material reads, so a part is one object with one material and one pass_index.
"""
import numpy as np


class Pal:
    """Palette: name -> index (1..), with a colour (sRGB hex) and an emission strength per entry."""

    def __init__(self, entries):
        self.names = ["-"] + list(entries)
        self.index = {n: i for i, n in enumerate(self.names)}
        self.rgb = np.zeros((len(self.names), 3), np.float32)
        self.emit = np.zeros(len(self.names), np.float32)
        for n, v in entries.items():
            hexc, em = (v, 0.0) if isinstance(v, str) else v
            c = np.array([int(hexc[i:i + 2], 16) for i in (1, 3, 5)], np.float32) / 255
            self.rgb[self.index[n]] = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)   # sRGB -> linear
            self.emit[self.index[n]] = em

    def __getitem__(self, n):
        return self.index[n] if isinstance(n, str) else n


class Grid:
    def __init__(self, pal, shape):
        self.pal, self.a = pal, np.zeros(shape, np.uint8)

    def box(self, x0, y0, z0, x1, y1, z1, c):
        """Fill [x0,x1) x [y0,y1) x [z0,z1) with colour c (a name, or 0 to carve); clipped to the grid."""
        s = self.a.shape
        sl = tuple(slice(max(int(lo), 0), max(min(int(hi), n), 0)) for lo, hi, n in ((x0, x1, s[0]), (y0, y1, s[1]), (z0, z1, s[2])))
        self.a[sl] = 0 if c == 0 else self.pal[c]
        return self

    def set(self, x, y, z, c):
        if all(0 <= v < n for v, n in zip((x, y, z), self.a.shape)):
            self.a[x, y, z] = 0 if c == 0 else self.pal[c]
        return self

    def paint(self, mask, c):
        self.a[mask] = self.pal[c]
        return self

    def rot90(self, k=1):
        """Turn about z by k quarter turns (the footprint's x and y swap for odd k)."""
        g = Grid(self.pal, self.a.shape)
        g.a = np.ascontiguousarray(np.rot90(self.a, k, axes=(0, 1)))
        g.a = g.a.copy(); g.pal = self.pal
        return g

    def mirror_x(self):
        g = Grid(self.pal, self.a.shape); g.a = self.a[::-1].copy(); return g

    def blit(self, other, ox, oy, oz):
        """Paste another grid in (non-empty voxels only), clipped."""
        o = other.a
        for ax, n in zip(range(3), self.a.shape):
            pass
        x0, y0, z0 = max(ox, 0), max(oy, 0), max(oz, 0)
        x1, y1, z1 = min(ox + o.shape[0], self.a.shape[0]), min(oy + o.shape[1], self.a.shape[1]), min(oz + o.shape[2], self.a.shape[2])
        if x1 <= x0 or y1 <= y0 or z1 <= z0:
            return self
        src = o[x0 - ox:x1 - ox, y0 - oy:y1 - oy, z0 - oz:z1 - oz]
        dst = self.a[x0:x1, y0:y1, z0:z1]
        dst[src > 0] = src[src > 0]
        return self


def _hash(i, j, k, seed):
    i, j, k, seed = int(i), int(j), int(k), int(seed)
    m = 0xFFFFFFFF
    h = ((i * 73856093) ^ (j * 19349663) ^ (k * 83492791) ^ (seed * 2654435761)) & m
    h = ((h ^ (h >> 13)) * 1274126177) & m
    return ((h ^ (h >> 16)) & 0xFFFF) / 65535.0


def faces(grid, pal, jitter=0.07, seed=1):
    """Exposed faces of a grid: (verts (n,4,3) in voxel units, colours (n,3), emission (n,))."""
    a = grid
    pad = np.pad(a, 1)
    V, C, E = [], [], []
    for ax in range(3):
        u, v = (ax + 1) % 3, (ax + 2) % 3
        for s in (1, -1):
            nb = np.roll(pad, -s, axis=ax)[1:-1, 1:-1, 1:-1]
            mask = (a > 0) & (nb == 0)
            idx = np.argwhere(mask)
            if not len(idx):
                continue
            base = idx.astype(np.float32)
            if s > 0:
                base[:, ax] += 1
            quad = np.zeros((4, 3), np.float32)
            quad[1, u] = 1; quad[2, u] = quad[2, v] = 1; quad[3, v] = 1
            if s < 0:
                quad = quad[::-1]
            V.append(base[:, None, :] + quad[None])
            col = pal.rgb[a[mask]]
            if jitter:
                h = np.array([_hash(i, j, k, seed * 7 + ax * 2 + (s > 0)) for i, j, k in idx], np.float32)
                col = col * (1 + (h[:, None] - 0.5) * 2 * jitter)
            C.append(col); E.append(pal.emit[a[mask]])
    if not V:
        return np.zeros((0, 4, 3), np.float32), np.zeros((0, 3), np.float32), np.zeros(0, np.float32)
    return np.concatenate(V), np.concatenate(C), np.concatenate(E)


_MATERIAL = None
_CLIPPED = {}


def material(clip=None, emit=True):
    """The one voxel material: base colour and emission colour from the face colour attribute, emission
    strength from the face attribute `Emit`; matte."""
    import bpy
    global _MATERIAL
    key = (clip, emit)
    if key != (None, True):
        try:
            _CLIPPED[key].name
            return _CLIPPED[key]
        except (KeyError, ReferenceError):
            pass
    elif _MATERIAL is not None:
        try:
            _MATERIAL.name
            return _MATERIAL
        except ReferenceError:
            pass
    m = bpy.data.materials.new(f"voxel_{clip}_{emit}")
    nt = m.node_tree
    b = nt.nodes["Principled BSDF"]
    col = nt.nodes.new("ShaderNodeAttribute"); col.attribute_name = "Col"
    em = nt.nodes.new("ShaderNodeAttribute"); em.attribute_name = "Emit"
    # a glowing face is mostly its own light: its diffuse share shrinks with the emission strength
    mn = nt.nodes.new("ShaderNodeMath"); mn.operation = "MINIMUM"; mn.inputs[1].default_value = 1.0
    nt.links.new(em.outputs["Fac"], mn.inputs[0])
    sh = nt.nodes.new("ShaderNodeMath"); sh.operation = "MULTIPLY_ADD"
    sh.inputs[1].default_value, sh.inputs[2].default_value = -0.85, 1.0
    nt.links.new(mn.outputs[0], sh.inputs[0])
    dim = nt.nodes.new("ShaderNodeMix"); dim.data_type = "RGBA"; dim.blend_type = "MULTIPLY"
    dim.inputs["Factor"].default_value = 1.0
    nt.links.new(col.outputs["Color"], dim.inputs["A"])
    nt.links.new(sh.outputs[0], dim.inputs["B"])
    nt.links.new(dim.outputs["Result"], b.inputs["Base Color"])
    if emit:
        nt.links.new(col.outputs["Color"], b.inputs["Emission Color"])
        nt.links.new(em.outputs["Fac"], b.inputs["Emission Strength"])
    else:
        # a part that never glows has no emission at all: Cycles then keeps its faces out of the light tree, which it rebuilds when
        # anything moves, and a rebuilt tree re-draws the noise pattern of the whole frame (still surfaces shimmer)
        nt.links.new(col.outputs["Color"], b.inputs["Base Color"])
        b.inputs["Emission Strength"].default_value = 0.0
    b.inputs["Roughness"].default_value = 0.85
    b.inputs["Specular IOR Level"].default_value = 0.15
    if clip is not None:
        # clip = (xmin, xmax) in world units: fragments outside are transparent (a tram or a person leaving through the block's end)
        geo = nt.nodes.new("ShaderNodeNewGeometry")
        sep = nt.nodes.new("ShaderNodeSeparateXYZ"); nt.links.new(geo.outputs["Position"], sep.inputs[0])
        lo = nt.nodes.new("ShaderNodeMath"); lo.operation = "LESS_THAN"; lo.inputs[1].default_value = clip[0]
        hi = nt.nodes.new("ShaderNodeMath"); hi.operation = "GREATER_THAN"; hi.inputs[1].default_value = clip[1]
        nt.links.new(sep.outputs["X"], lo.inputs[0]); nt.links.new(sep.outputs["X"], hi.inputs[0])
        ad = nt.nodes.new("ShaderNodeMath"); ad.operation = "ADD"; ad.use_clamp = True
        nt.links.new(lo.outputs[0], ad.inputs[0]); nt.links.new(hi.outputs[0], ad.inputs[1])
        # a cut shows no hollow: the inside of a clipped part (back faces) is transparent too
        ad2 = nt.nodes.new("ShaderNodeMath"); ad2.operation = "ADD"; ad2.use_clamp = True
        nt.links.new(ad.outputs[0], ad2.inputs[0]); nt.links.new(geo.outputs["Backfacing"], ad2.inputs[1])
        ad = ad2
        tr = nt.nodes.new("ShaderNodeBsdfTransparent")
        mx = nt.nodes.new("ShaderNodeMixShader")
        out = nt.nodes["Material Output"]
        nt.links.new(ad.outputs[0], mx.inputs["Fac"])
        nt.links.new(b.outputs["BSDF"], mx.inputs[1]); nt.links.new(tr.outputs[0], mx.inputs[2])
        nt.links.new(mx.outputs[0], out.inputs["Surface"])
        _CLIPPED[key] = m
        return m
    _MATERIAL = m
    return m


def mesh_object(name, grid, pal, offset=(0, 0, 0), voxel=0.1, pass_index=0, pivot=None, jitter=0.07, seed=1, clip=None, emit=True):
    """One Blender object for a grid placed at integer voxel `offset` (its corner). The object's origin
    is `pivot` (voxel coordinates in the world, default the offset) so S2 can turn doors and wheels."""
    import bpy
    V, C, E = faces(grid.a if isinstance(grid, Grid) else grid, pal, jitter, seed)
    off = np.array(offset, np.float32)
    piv = off if pivot is None else np.array(pivot, np.float32)
    co = (V + off - piv) * voxel
    n = len(V)
    me = bpy.data.meshes.new(name)
    me.vertices.add(n * 4)
    me.vertices.foreach_set("co", co.reshape(-1).astype(np.float32))
    me.loops.add(n * 4)
    me.loops.foreach_set("vertex_index", np.arange(n * 4, dtype=np.int32))
    me.polygons.add(n)
    me.polygons.foreach_set("loop_start", np.arange(n, dtype=np.int32) * 4)
    me.update(calc_edges=True)
    ca = me.color_attributes.new("Col", "FLOAT_COLOR", "FACE")
    rgba = np.concatenate([C, np.ones((n, 1), np.float32)], 1)
    ca.data.foreach_set("color", rgba.reshape(-1))
    ea = me.attributes.new("Emit", "FLOAT", "FACE")
    ea.data.foreach_set("value", E.astype(np.float32))
    me.materials.append(material(clip, emit))
    ob = bpy.data.objects.new(name, me)
    ob.location = piv * voxel
    ob.pass_index = pass_index
    bpy.context.scene.collection.objects.link(ob)
    return ob
