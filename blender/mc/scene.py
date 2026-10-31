"""
Scene: materials (procedural PBR or LabPBR), prop prototypes, lights, sky, fog, camera, render
settings, and build_world() which assembles everything. Shared-namespace module.
"""

import math
import os
import random
import statistics

import bmesh
import bpy
from mathutils import Matrix, Vector

FLUIDS = {
    "water_shallow": dict(color=(0.10, 0.42, 0.50), rough=0.03, transmission=1.0, ior=1.333,
                          bump=0.08, scale=3.0, bevel=0.0),
    "water_deep":    dict(color=(0.02, 0.13, 0.20), rough=0.03, transmission=1.0, ior=1.333,
                          bump=0.08, scale=3.0, bevel=0.0),
    "lava":          dict(color=(0.22, 0.02, 0.00), rough=0.90, bump=0.60, scale=4.0,
                          speck=(1.00, 0.45, 0.05), density=0.35, speck_scale=3.0,
                          emit=14.0, bevel=0.0),
}

PROP_MATS = {
    "flower_stem":    dict(color=(0.05, 0.20, 0.03), rough=0.60, sss=0.3, sss_radius=(0.5, 0.8, 0.2)),
    "flower_yellow":  dict(color=(0.85, 0.70, 0.05), rough=0.50, sss=0.2),
    "flower_red":     dict(color=(0.60, 0.04, 0.03), rough=0.50, sss=0.2),
    "flower_blue":    dict(color=(0.08, 0.20, 0.70), rough=0.50, sss=0.2),
    "mushroom_stem":  dict(color=(0.70, 0.68, 0.60), rough=0.70),
    "mushroom_red":   dict(color=(0.55, 0.04, 0.03), rough=0.45),
    "mushroom_brown": dict(color=(0.22, 0.13, 0.07), rough=0.70),
    "cactus":         dict(color=(0.08, 0.28, 0.06), rough=0.60, sss=0.25,
                           sss_radius=(0.4, 0.8, 0.2), speck=(0.02, 0.06, 0.01), density=0.30),
    "dead_bush":      dict(color=(0.22, 0.14, 0.06), rough=0.90),
    "cane":           dict(color=(0.15, 0.38, 0.12), rough=0.50, sss=0.2, sss_radius=(0.4, 0.8, 0.2)),
    "lily":           dict(color=(0.05, 0.25, 0.05), rough=0.40, sss=0.2),
    "tuft_stem":      dict(color=(0.12, 0.38, 0.06), rough=0.70, sss=0.35, sss_radius=(0.6, 0.9, 0.2),
                           bump=0.2, scale=20.0),
    "torch_wood":     dict(color=(0.30, 0.18, 0.08), rough=0.70, bump=0.4, scale=24.0),
    "torch_flame":    dict(color=(1.0, 0.55, 0.15), rough=0.50, emit=30.0, scale=5.0),
}


def _clear_previous(everything):
    for ob in list(bpy.data.objects):
        if everything or ob.name.startswith("MC_"):
            bpy.data.objects.remove(ob, do_unlink=True)
    for col in list(bpy.data.collections):
        if col.name.startswith("MC_"):
            bpy.data.collections.remove(col)
    for blocks in (bpy.data.meshes, bpy.data.lights, bpy.data.cameras):
        for blk in list(blocks):
            if blk.name.startswith("MC_") and blk.users == 0:
                blocks.remove(blk)


# ----------------------------------------------------------------- materials
def _load_labpbr(nodes, pack, name):
    """LabPBR files: <name>.png (albedo), <name>_n.png (normal, height in alpha),
    <name>_s.png (R smoothness, G F0/metal, B porosity, A emission).
    Channel layout as commonly documented for LabPBR 1.3. Verify it against your pack's spec."""
    found = {}
    for key, suffix, space in (("c", "", "sRGB"), ("n", "_n", "Non-Color"), ("s", "_s", "Non-Color")):
        path = os.path.join(pack, f"{name}{suffix}.png")
        if not os.path.exists(path):
            continue
        img = bpy.data.images.load(path, check_existing=True)
        img.colorspace_settings.name = space
        node = nodes.new("ShaderNodeTexImage")
        node.image = img
        node.interpolation = "Closest"                   # pixel art stays crisp
        node.extension = "REPEAT"
        found[key] = node
    return found


def _wire_labpbr(nodes, links, bsdf, bev, bmp, tex):
    """Returns the socket that drives height (or None)."""
    links.new(tex["c"].outputs["Color"], bsdf.inputs["Base Color"])
    height = None
    if "n" in tex:
        nm = nodes.new("ShaderNodeNormalMap")
        links.new(tex["n"].outputs["Color"], nm.inputs["Color"])   # the pack supplies the micro-relief,
        links.new(nm.outputs["Normal"], bmp.inputs["Normal"])     # so the procedural bevel is skipped
        links.new(tex["n"].outputs["Alpha"], bmp.inputs["Height"])
        height = tex["n"].outputs["Alpha"]
    else:
        links.new(bev.outputs["Normal"], bmp.inputs["Normal"])
    if "s" in tex:
        sep = nodes.new("ShaderNodeSeparateColor")
        links.new(tex["s"].outputs["Color"], sep.inputs["Color"])
        inv = nodes.new("ShaderNodeMath")                # roughness = 1 - smoothness
        inv.operation = "SUBTRACT"
        inv.inputs[0].default_value = 1.0
        links.new(sep.outputs["Red"], inv.inputs[1])
        links.new(inv.outputs["Value"], bsdf.inputs["Roughness"])
        metal = nodes.new("ShaderNodeMapRange")          # F0 >= 230 counts as metal
        metal.inputs["From Min"].default_value = 229 / 255
        links.new(sep.outputs["Green"], metal.inputs["Value"])
        links.new(metal.outputs["Result"], bsdf.inputs["Metallic"])
        glow = nodes.new("ShaderNodeMath")
        glow.operation = "MULTIPLY"
        glow.inputs[1].default_value = 4.0
        links.new(tex["s"].outputs["Alpha"], glow.inputs[0])
        links.new(glow.outputs["Value"], bsdf.inputs["Emission Strength"])
    return height


def _wire_procedural(nodes, links, bsdf, bev, bmp, color, rough, scale, uv,
                     speck, density, speck_scale, emit):
    """Returns (colour socket, height socket)."""
    coords = nodes.new("ShaderNodeTexCoord")
    noise = nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = scale
    noise.inputs["Detail"].default_value = 6.0
    links.new(coords.outputs["UV" if uv else "Object"], noise.inputs["Vector"])

    base = nodes.new("ShaderNodeMix")                    # colour variation around the albedo
    base.data_type = "RGBA"
    a, b = [s for s in base.inputs if s.type == "RGBA"]
    a.default_value = (*(c * 0.75 for c in color), 1.0)
    b.default_value = (*(min(1.0, c * 1.2) for c in color), 1.0)
    links.new(noise.outputs["Fac"], base.inputs["Factor"])
    color_out = [s for s in base.outputs if s.type == "RGBA"][0]

    speck_mask = None
    if speck:                                            # sparse second colour: ore, bark, leaf tips
        sn = nodes.new("ShaderNodeTexNoise")
        sn.inputs["Scale"].default_value = speck_scale
        sn.inputs["Detail"].default_value = 2.0
        links.new(coords.outputs["UV" if uv else "Object"], sn.inputs["Vector"])
        ramp = nodes.new("ShaderNodeValToRGB")
        thr = statistics.NormalDist(0.5, 0.12).inv_cdf(1.0 - density)   # noise Fac ~ N(0.5, 0.12)
        ramp.color_ramp.elements[0].position = thr - 0.02
        ramp.color_ramp.elements[0].color = (0.0, 0.0, 0.0, 1.0)
        ramp.color_ramp.elements[1].position = thr + 0.02
        ramp.color_ramp.elements[1].color = (1.0, 1.0, 1.0, 1.0)
        links.new(sn.outputs["Fac"], ramp.inputs["Fac"])
        smix = nodes.new("ShaderNodeMix")
        smix.data_type = "RGBA"
        sa, sb = [s for s in smix.inputs if s.type == "RGBA"]
        sb.default_value = (*speck, 1.0)
        links.new(color_out, sa)
        links.new(ramp.outputs["Color"], smix.inputs["Factor"])
        color_out = [s for s in smix.outputs if s.type == "RGBA"][0]
        speck_mask = ramp.outputs["Color"]

    links.new(color_out, bsdf.inputs["Base Color"])

    rmap = nodes.new("ShaderNodeMapRange")              # roughness breakup
    rmap.inputs["To Min"].default_value = max(0.0, rough - 0.12)
    rmap.inputs["To Max"].default_value = min(1.0, rough + 0.12)
    links.new(noise.outputs["Fac"], rmap.inputs["Value"])
    links.new(rmap.outputs["Result"], bsdf.inputs["Roughness"])

    links.new(noise.outputs["Fac"], bmp.inputs["Height"])
    links.new(bev.outputs["Normal"], bmp.inputs["Normal"])

    if emit:
        if speck_mask is not None:                       # glow only where the speckles are
            glow = nodes.new("ShaderNodeMath")
            glow.operation = "MULTIPLY"
            glow.inputs[1].default_value = emit
            links.new(speck_mask, glow.inputs[0])
            bsdf.inputs["Emission Color"].default_value = (*speck, 1.0)
            links.new(glow.outputs["Value"], bsdf.inputs["Emission Strength"])
        else:
            bsdf.inputs["Emission Strength"].default_value = emit
            links.new(color_out, bsdf.inputs["Emission Color"])
    return color_out, noise.outputs["Fac"]


def _set_disp_method(mat):
    for holder in (mat, getattr(mat, "cycles", None)):
        if holder is not None and hasattr(holder, "displacement_method"):
            holder.displacement_method = "BOTH"
            return


def make_material(name, color, rough=0.8, metal=0.0, sss=0.0, sss_radius=(1.0, 0.2, 0.1),
                  emit=0.0, bump=0.2, scale=10.0, uv=True, transmission=0.0, ior=1.45,
                  bevel=0.03, speck=None, density=0.2, speck_scale=7.0, disp=0.0, pack=None):
    mat = bpy.data.materials.get("MC_" + name) or bpy.data.materials.new("MC_" + name)
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    nodes.clear()
    out = nodes.new("ShaderNodeOutputMaterial")
    bsdf = nodes.new("ShaderNodeBsdfPrincipled")
    links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    bsdf.inputs["Metallic"].default_value = metal
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["IOR"].default_value = ior
    bsdf.inputs["Transmission Weight"].default_value = transmission
    bsdf.inputs["Subsurface Weight"].default_value = sss
    bsdf.inputs["Subsurface Radius"].default_value = sss_radius
    bsdf.inputs["Subsurface Scale"].default_value = 0.05

    bev = nodes.new("ShaderNodeBevel")                   # micro-bevel: highlights on cube edges
    bev.inputs["Radius"].default_value = bevel
    bmp = nodes.new("ShaderNodeBump")
    bmp.inputs["Strength"].default_value = bump
    bmp.inputs["Distance"].default_value = 0.05
    links.new(bmp.outputs["Normal"], bsdf.inputs["Normal"])

    tex = _load_labpbr(nodes, pack, name) if pack else {}
    if "c" in tex:
        height = _wire_labpbr(nodes, links, bsdf, bev, bmp, tex)
    else:
        _, height = _wire_procedural(nodes, links, bsdf, bev, bmp, color, rough, scale, uv,
                                     speck, density, speck_scale, emit)

    if disp and height is not None:                      # true displacement along the normal
        dnode = nodes.new("ShaderNodeDisplacement")
        dnode.inputs["Scale"].default_value = disp
        dnode.inputs["Midlevel"].default_value = 0.5
        links.new(height, dnode.inputs["Height"])
        links.new(dnode.outputs["Displacement"], out.inputs["Displacement"])
        _set_disp_method(mat)
    return mat


def build_materials(cfg):
    mats = {}
    for name, spec in BLOCKS.items():
        mats[name] = make_material(name, **spec, bevel=cfg["bevel"], disp=cfg["displacement"],
                                   pack=cfg["texture_dir"])
    for name, spec in FLUIDS.items():
        mats[name] = make_material(name, **spec)
    for name, spec in PROP_MATS.items():
        mats[name] = make_material(name, uv=False, bevel=0.0, **spec)
    mats["sea"] = make_material("sea", color=(0.02, 0.07, 0.12), rough=0.15, uv=False, bevel=0.0)
    return mats


def write_test_labpbr(folder):
    """A synthetic LabPBR-layout pack (16x16 per block), for exercising the loader. Not a real pack."""
    os.makedirs(folder, exist_ok=True)
    rnd = random.Random(3)
    for name, spec in BLOCKS.items():
        base, rough = spec["color"], spec["rough"]
        albedo, normal, specular = [], [], []
        for _ in range(256):
            k = 1.0 + rnd.uniform(-0.08, 0.08)
            albedo += [min(1.0, max(0.0, c * k)) for c in base] + [1.0]
            nx, ny = rnd.uniform(-0.15, 0.15), rnd.uniform(-0.15, 0.15)
            normal += [0.5 + nx / 2, 0.5 + ny / 2, 1.0, rnd.uniform(0.3, 0.7)]
            specular += [1.0 - rough, 0.0, 0.0, 0.0]
        for suffix, pixels, space in (("", albedo, "sRGB"), ("_n", normal, "Non-Color"),
                                      ("_s", specular, "Non-Color")):
            img = bpy.data.images.new(f"mc_test_{name}{suffix}", 16, 16, alpha=True)
            img.colorspace_settings.name = space
            img.pixels.foreach_set(pixels)
            img.filepath_raw = os.path.join(folder, f"{name}{suffix}.png")
            img.file_format = "PNG"
            img.save()
            bpy.data.images.remove(img)
    return folder


# ----------------------------------------------------------------- prototypes
def _cone(bm, r1, r2, depth, center=(0.0, 0.0, 0.0), seg=8, tilt=None):
    ret = bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=seg,
                                radius1=r1, radius2=r2, depth=depth)
    m = Matrix.Translation(center)
    if tilt:
        m = m @ Matrix.Rotation(tilt[0], 4, tilt[1])
    bmesh.ops.transform(bm, matrix=m, verts=ret["verts"])


def _ico(bm, r, scale=(1.0, 1.0, 1.0), loc=(0.0, 0.0, 0.0), subdiv=2, jitter=0.0, rnd=None):
    ret = bmesh.ops.create_icosphere(bm, subdivisions=subdiv, radius=r)
    if jitter and rnd is not None:
        for v in ret["verts"]:
            v.co *= 1.0 + rnd.uniform(-jitter, jitter)
    m = Matrix.Translation(loc) @ Matrix.Diagonal((scale[0], scale[1], scale[2], 1.0))
    bmesh.ops.transform(bm, matrix=m, verts=ret["verts"])


def _proto(name, parts):
    """One mesh from [(build(bm), material)]; each part gets its own material slot."""
    bm = bmesh.new()
    me = bpy.data.meshes.new(name)
    for i, (build, mat) in enumerate(parts):
        n0 = len(bm.faces)
        build(bm)
        for f in list(bm.faces)[n0:]:
            f.material_index = i
        me.materials.append(mat)
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    bm.to_mesh(me)
    bm.free()
    return me


def _tuft_mesh(mat):
    """Three bent, triangular-section blades per tuft. Real 3D, not crossed quads."""
    rnd = random.Random(7)
    verts, faces = [], []
    for _ in range(3):
        ang = rnd.uniform(0, math.tau)
        dx, dy = math.cos(ang), math.sin(ang)
        h, lean = rnd.uniform(0.55, 0.8), rnd.uniform(0.25, 0.5)
        start, rings = len(verts), 4
        for i in range(rings):
            t = i / (rings - 1)
            cx, cy = dx * lean * h * t * t, dy * lean * h * t * t
            cz = h * t
            w = 0.045 * (1.0 - t) + 0.002
            verts += [
                (cx - dy * w, cy + dx * w, cz),
                (cx + dy * w, cy - dx * w, cz),
                (cx + dx * w * 0.6, cy + dy * w * 0.6, cz),
            ]
        for i in range(rings - 1):
            for k in range(3):
                a = start + 3 * i + k
                b = start + 3 * i + (k + 1) % 3
                c = start + 3 * (i + 1) + (k + 1) % 3
                d = start + 3 * (i + 1) + k
                faces.append((a, b, c, d))
    me = bpy.data.meshes.new("MC_tall_grass")
    me.from_pydata(verts, [], faces)
    me.materials.append(mat)
    me.update()
    return me


def _dead_bush(bm):
    for center, angle, axis in (((0.0, 0.0, 0.12), 0.6, "X"),
                                ((0.04, 0.02, 0.10), -0.9, "Y"),
                                ((-0.03, 0.0, 0.10), 1.1, "X")):
        _cone(bm, 0.015, 0.012, 0.35, center=center, seg=4, tilt=(angle, axis))


def _cactus(bm):
    _cone(bm, 0.20, 0.20, 2.5, center=(0.0, 0.0, 1.25), seg=10)
    _cone(bm, 0.085, 0.085, 0.45, center=(0.22, 0.0, 1.0), seg=8, tilt=(math.pi / 2, "Y"))
    _cone(bm, 0.085, 0.085, 0.50, center=(0.42, 0.0, 1.25), seg=8)


def build_prototypes(mats, rnd):
    def flower(name, head):
        return _proto(name, [
            (lambda bm: _cone(bm, 0.018, 0.018, 0.42, center=(0, 0, 0.21), seg=5), mats["flower_stem"]),
            (lambda bm: _ico(bm, 0.075, scale=(1, 1, 0.6), loc=(0, 0, 0.44), subdiv=1), mats[head]),
        ])

    def mushroom(name, cap):
        return _proto(name, [
            (lambda bm: _cone(bm, 0.05, 0.04, 0.22, center=(0, 0, 0.11), seg=8), mats["mushroom_stem"]),
            (lambda bm: _ico(bm, 0.16, scale=(1, 1, 0.5), loc=(0, 0, 0.24), subdiv=2), mats[cap]),
        ])

    return {
        "tall_grass": _tuft_mesh(mats["tuft_stem"]),
        "flower_yellow": flower("MC_flower_yellow", "flower_yellow"),
        "flower_red": flower("MC_flower_red", "flower_red"),
        "flower_blue": flower("MC_flower_blue", "flower_blue"),
        "mushroom_red": mushroom("MC_mushroom_red", "mushroom_red"),
        "mushroom_brown": mushroom("MC_mushroom_brown", "mushroom_brown"),
        "boulder": _proto("MC_boulder", [(lambda bm: _ico(bm, 0.5, scale=(1, 1, 0.7), loc=(0, 0, 0.3),
                                                           subdiv=2, jitter=0.25, rnd=rnd), mats["stone"])]),
        "cactus": _proto("MC_cactus", [(_cactus, mats["cactus"])]),
        "dead_bush": _proto("MC_dead_bush", [(_dead_bush, mats["dead_bush"])]),
        "sugar_cane": _proto("MC_sugar_cane", [(lambda bm: _cone(bm, 0.07, 0.07, 3.0, center=(0, 0, 1.5), seg=6),
                                                mats["cane"])]),
        "lily_pad": _proto("MC_lily_pad", [(lambda bm: _cone(bm, 0.45, 0.45, 0.02, center=(0, 0, 0.01), seg=12),
                                            mats["lily"])]),
        "stalactite": _proto("MC_stalactite", [(lambda bm: _cone(bm, 0.03, 0.30, 1.5, center=(0, 0, -0.75),
                                                                 seg=7), mats["stone"])]),
        "stalagmite": _proto("MC_stalagmite", [(lambda bm: _cone(bm, 0.30, 0.03, 1.5, center=(0, 0, 0.75),
                                                                 seg=7), mats["stone"])]),
        "torch_stick": _proto("MC_torch_stick", [(lambda bm: _box(bm, (0.125, 0.125, 0.625), (0, 0, 0.3125)),
                                                  mats["torch_wood"])]),
        "torch_flame": _proto("MC_torch_flame", [(lambda bm: _ico(bm, 0.07, subdiv=2), mats["torch_flame"])]),
    }


# ----------------------------------------------------------------- props, lights
PROP_ZOFF = {"lily_pad": 0.92, "boulder": -0.15}      # Blender Z offset from the anchor cell


def _prop_scale(kind, rnd):
    u = rnd.uniform(0.85, 1.15)
    if kind == "boulder":
        return Vector((rnd.uniform(0.7, 1.4), rnd.uniform(0.7, 1.4), rnd.uniform(0.6, 1.0)))
    if kind in ("stalactite", "stalagmite"):
        return Vector((u, u, rnd.uniform(0.7, 1.3)))
    return Vector((u, u, u))


def add_props(extra, protos, cfg):
    rnd = random.Random(cfg["seed"] + 5)
    for kind, anchors in extra["props"].items():
        if kind == "torch":
            continue
        for (x, y, z) in anchors:
            ob = bpy.data.objects.new(f"MC_{kind}_{x}_{y}_{z}", protos[kind])
            ob.location = (x + 0.5 + rnd.uniform(-0.25, 0.25),
                           z + 0.5 + rnd.uniform(-0.25, 0.25),
                           y + PROP_ZOFF.get(kind, 0.0))
            ob.rotation_euler = (0.0, 0.0, rnd.uniform(0, math.tau))
            ob.scale = _prop_scale(kind, rnd)
            COL.objects.link(ob)
            register_prop((x, y, z), kind, [ob])


def add_torches(extra, protos):
    lamp = bpy.data.lights.new("MC_torch_light", "POINT")
    lamp.energy, lamp.color, lamp.shadow_soft_size = 25.0, (1.0, 0.6, 0.3), 0.05
    for (x, y, z) in extra["props"]["torch"]:
        base = (x + 0.5, z + 0.5, y)
        parts = []
        for name, proto, off in (("MC_torch", protos["torch_stick"], 0.0),
                                 ("MC_torch_flame", protos["torch_flame"], 0.66)):
            ob = bpy.data.objects.new(f"{name}_{x}_{y}_{z}", proto)
            ob.location = (base[0], base[1], base[2] + off)
            COL.objects.link(ob)
            parts.append(ob)
        ob = bpy.data.objects.new(f"MC_torch_light_{x}_{y}_{z}", lamp)
        ob.location = (base[0], base[1], base[2] + 0.7)
        COL.objects.link(ob)
        parts.append(ob)
        register_prop((x, y, z), "torch", parts)


def add_lava_lights(lava_tops):
    lava = bpy.data.lights.new("MC_lava_light", "POINT")
    lava.energy, lava.color, lava.shadow_soft_size = 60.0, (1.0, 0.42, 0.08), 0.3
    step = max(1, len(lava_tops) // 40)
    for i, (x, y, z) in enumerate(lava_tops[::step][:40]):
        ob = bpy.data.objects.new(f"MC_lava_light_{i}", lava)
        ob.location = (x + 0.5, z + 0.5, y + 0.95)
        COL.objects.link(ob)


# ----------------------------------------------------------------- world, camera, render
def add_sea_plane(cfg):
    """Water around the world, so the sky's horizon reads as sea rather than dark ground."""
    bm = bmesh.new()
    _box(bm, (400.0, 400.0, 0.2), (cfg["size_x"] * 0.5, cfg["size_z"] * 0.5, -0.3))
    me = bpy.data.meshes.new("MC_sea")
    bm.to_mesh(me)
    bm.free()
    me.materials.append(MATS["sea"])
    ob = bpy.data.objects.new("MC_sea", me)
    COL.objects.link(ob)


def add_fog_volume(cfg):
    """Bounded haze box for god rays. Not in the world shader: an infinite medium attenuates the
    sky light reaching every surface and the scene goes black."""
    pad = 2.0
    x0, x1 = -pad, cfg["size_x"] + pad
    y0, y1 = -pad, cfg["size_z"] + pad                    # Blender Y = Minecraft z
    z0, z1 = -pad, cfg["size_y"] + pad                    # Blender Z = Minecraft y
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    scale = Matrix.Diagonal((x1 - x0, y1 - y0, z1 - z0, 1.0))
    move = Matrix.Translation(((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2))
    bmesh.ops.transform(bm, matrix=move @ scale, verts=bm.verts)
    me = bpy.data.meshes.new("MC_fog")
    bm.to_mesh(me)
    bm.free()

    mat = bpy.data.materials.get("MC_fog") or bpy.data.materials.new("MC_fog")
    mat.use_nodes = True
    nodes, links = mat.node_tree.nodes, mat.node_tree.links
    nodes.clear()
    out = nodes.new("ShaderNodeOutputMaterial")
    haze = nodes.new("ShaderNodeVolumeScatter")           # no surface BSDF: invisible except as fog
    haze.inputs["Density"].default_value = cfg["fog_density"]
    haze.inputs["Anisotropy"].default_value = 0.6         # forward scatter = sun shafts
    links.new(haze.outputs["Volume"], out.inputs["Volume"])
    me.materials.append(mat)
    ob = bpy.data.objects.new("MC_fog", me)
    COL.objects.link(ob)


def setup_world(cfg, scene):
    world = bpy.data.worlds.get("MC_world") or bpy.data.worlds.new("MC_world")
    scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    sky = nt.nodes.new("ShaderNodeTexSky")
    _set_enum(sky, "sky_type", "MULTIPLE_SCATTERING", "NISHITA", "SINGLE_SCATTERING")
    sky.sun_elevation = math.radians(cfg["sun_elevation"])
    sky.sun_rotation = math.radians(cfg["sun_rotation"])
    sky.sun_disc = True
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Strength"].default_value = 1.0
    out = nt.nodes.new("ShaderNodeOutputWorld")
    nt.links.new(sky.outputs["Color"], bg.inputs["Color"])
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])


def setup_camera(cfg, scene):
    cd = bpy.data.cameras.new("MC_camera")
    cd.lens = 24.0
    cam = bpy.data.objects.new("MC_camera", cd)
    COL.objects.link(cam)
    eye = Vector((-16.0, cfg["size_z"] + 22.0, 34.0))     # north-west, looking over the lake
    target = Vector((cfg["size_x"] * 0.52, cfg["size_z"] * 0.52, 10.0))
    d = target - eye
    cam.location = eye
    cam.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()
    cd.dof.use_dof = True
    cd.dof.focus_distance = d.length
    cd.dof.aperture_fstop = 4.0
    scene.camera = cam


def setup_render(cfg, scene):
    scene.render.engine = "CYCLES"
    scene.render.resolution_x, scene.render.resolution_y = cfg["res"]
    scene.render.resolution_percentage = 100
    scene.render.film_transparent = False
    scene.render.image_settings.file_format = "PNG"
    vs = scene.view_settings
    _set_enum(vs, "view_transform", cfg["view_transform"], "AgX", "Filmic")
    vs.exposure = cfg["exposure"]
    c = scene.cycles
    c.samples = cfg["samples"]
    c.use_denoising = True
    _set_enum(c, "denoiser", "OPENIMAGEDENOISE")
    # Adaptive subdivision (true displacement) grows without bound for surfaces close to the
    # camera; cap the depth and coarsen the dicing so close-ups stay within memory.
    for attr, val in (("caustics_reflective", True), ("caustics_refractive", True),
                      ("volume_step_rate", 0.5), ("volume_bounces", 2),
                      ("max_subdivisions", 4), ("dicing_rate", 2.0)):
        if hasattr(c, attr):                              # names drift between Cycles versions
            setattr(c, attr, val)


def build_world():
    """Assemble the whole scene from CFG. Safe to call again: it replaces the MC_* objects."""
    global MATS, GRID, COLS, EXTRA, COL, PROTOS, CHUNK_OBJS, PROP_REG, PROP_KIND, SELECTED
    cfg = CFG
    scene = bpy.context.scene
    _clear_previous(cfg["clear_scene"])
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    PROP_REG, PROP_KIND, CHUNK_OBJS = {}, {}, {}

    MATS = build_materials(cfg)
    if cfg["region_dir"]:
        GRID = load_region_grid(cfg)
        COLS = compute_columns(GRID, cfg)
        EXTRA = {"props": empty_props(), "trees": 0, "biomes": {}}
    else:
        GRID, COLS, EXTRA = generate_world(cfg)

    COL = bpy.data.collections.new("MC_world")
    scene.collection.children.link(COL)
    rebuild_all_chunks()

    PROTOS = build_prototypes(MATS, random.Random(cfg["seed"] + 9))
    add_props(EXTRA, PROTOS, cfg)
    add_torches(EXTRA, PROTOS)
    lava_tops = [(x, y, z) for (x, y, z), b in GRID.items() if b == "lava" and (x, y + 1, z) not in GRID]
    add_lava_lights(lava_tops)
    add_sea_plane(cfg)
    add_fog_volume(cfg)
    setup_world(cfg, scene)
    setup_camera(cfg, scene)
    setup_render(cfg, scene)

    init_inventory()
    SELECTED = 0
    spawn_player()
    build_character()
    setup_player_camera()

    counts = {k: len(v) for k, v in EXTRA["props"].items() if v}
    print(f"[MC] voxels={len(GRID)} lava_tops={len(lava_tops)} trees={EXTRA['trees']} biomes={EXTRA['biomes']}")
    print(f"[MC] props={counts}")
    print(f"[MC] chunks={len(CHUNK_OBJS)} player at {tuple(round(v, 2) for v in PLAYER['pos'])}")
    if cfg["out"]:
        scene.render.filepath = cfg["out"]
        bpy.ops.render.render(write_still=True)
        print(f"[MC] wrote {cfg['out']}")
