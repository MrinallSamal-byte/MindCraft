"""
Entry point for the Minecraft-style world.

Headless build or render (does not touch an open Blender session):
  blender -b -P blender/mc/run.py -- --out /abs/render.png --samples 64 --res 1280 720
  blender -b -P blender/mc/run.py -- --region /abs/world/region --out /abs/render.png

Self-test: builds a world, exercises break, place, props, gravity, jump, walls and a
region-file world, and prints PASS or FAIL per check:
  blender -b -P blender/mc/run.py -- --selftest

Live session (MCP): exec this file into a namespace, call load(ns), set CFG if needed, call build_world().
"""

import math
import os
import sys
import tempfile

BASE = os.path.dirname(os.path.abspath(globals().get("__file__", "/home/mrinall-samal/Project-v2/mindcraft/blender/mc/run.py")))
MODULES = ("core.py", "region.py", "scene.py", "character.py")
SCRATCH = os.path.join(tempfile.gettempdir(), "mindcraft_scratch")
os.makedirs(SCRATCH, exist_ok=True)


def load(ns):
    """Execute the world modules into one namespace and register it as the live state."""
    import bpy
    ns.setdefault("__file__", os.path.join(BASE, "run.py"))
    for name in MODULES:
        path = os.path.join(BASE, name)
        with open(path) as f:
            exec(compile(f.read(), path, "exec"), ns)
    bpy.app.driver_namespace["mc_state"] = ns
    return ns


def has_face(mesh, center, normal, tol=1e-3):
    """True when the mesh has a polygon with this centre and normal (Blender coordinates)."""
    from mathutils import Vector
    c, n = Vector(center), Vector(normal)
    return any((p.center - c).length < tol and (p.normal - n).length < tol for p in mesh.polygons)


def selftest(ns):
    """Behaviour checks on the built world. Returns True when every check passes."""
    import bpy
    results = []

    def check(name, ok, detail=""):
        results.append(bool(ok))
        print(f"[TEST] {'PASS' if ok else 'FAIL'} {name} {detail}".rstrip())

    grid, cols, P = ns["GRID"], ns["COLS"], ns["PLAYER"]
    inv = ns["INVENTORY"]

    # 1. region reader round trip on a file written by this code
    region_dir = os.path.join(SCRATCH, "mc_region_test")
    ok, detail = ns["test_region_reader"](region_dir)
    check("region reader round trip", ok, str(detail))

    # 2. spawn stands on grass with air above
    px, py, pz = P["pos"]
    cx, cz = int(math.floor(px)), int(math.floor(pz))
    fy = int(py)
    check("spawn on grass", grid.get((cx, fy - 1, cz)) == "grass" and grid.get((cx, fy, cz)) is None,
          f"pos={tuple(round(v, 2) for v in P['pos'])}")

    # 3. break, then place, on the ground in front of the player
    P["yaw"], P["pitch"] = 0.0, -0.45
    hit = ns["target"]()
    check("raycast hits the ground", hit is not None, f"hit={hit[0] if hit else None}")
    if hit is not None:
        cell = hit[0]
        before_block = grid.get(cell)
        drop = ns["DROPS"].get(before_block, before_block)
        inv_before = inv.get(drop, 0)
        chunk = ns["chunk_of"](cell[0], cell[2])
        polys_before = len(ns["CHUNK_OBJS"][chunk]["solid"].data.polygons)
        below = (cell[0] + 0.5, cell[2] + 0.5, cell[1])
        had_below_face = has_face(ns["CHUNK_OBJS"][chunk]["solid"].data, below, (0, 0, 1))
        broken = ns["act_break"]()
        gained = inv.get(drop, 0) - inv_before
        check("break removes the block and gives its drop",
              broken == before_block and grid.get(cell) is None and gained == 1,
              f"{before_block} -> air, +{gained} {drop}")
        me = ns["CHUNK_OBJS"][chunk]["solid"].data
        exposed = (cell[0] + 0.5, cell[2] + 0.5, cell[1])   # top of the block below, Blender coords
        check("break exposes the block below and rebuilds the chunk mesh",
              has_face(me, exposed, (0, 0, 1)) and not had_below_face,
              f"polygons {polys_before} -> {len(me.polygons)}")

        ns["select_slot"](0)                                 # stone
        hit2 = ns["target"]()
        stone_before = inv["stone"]
        placed = ns["act_place"]()
        place_cell = placed[0] if placed else None
        check("place puts the selected block in the cell",
              placed is not None and grid.get(place_cell) == "stone" and inv["stone"] == stone_before - 1,
              f"cell={place_cell} hit={hit2[0] if hit2 else None}")
        if place_cell is not None:
            ns["break_block"](place_cell)                    # undo the test block
        ns["set_block"](cell, before_block)                  # and the ground we broke
        inv[drop] = inv.get(drop, 0) - 1

    # 4. placing into an occupied cell is refused
    occupied = next(c for c, b in grid.items() if b == "stone")
    check("cannot place into an occupied cell", ns["place_block"](occupied, "dirt") is False)

    # 5. a block cannot be placed where the player stands
    feet = (cx, fy, cz)
    check("cannot place inside the player", ns["_player_overlaps"](feet))

    # 6. breaking the support removes the prop that stands on it
    flower = next((a for a, k in ns["PROP_KIND"].items() if k.startswith("flower")), None)
    if flower is None:
        check("breaking support removes a flower", False, "no flower in this world")
    else:
        names = [ob.name for ob in ns["PROP_REG"][flower]]
        support = (flower[0], flower[1] - 1, flower[2])
        support_block = grid.get(support)
        ns["break_block"](support)
        gone = flower not in ns["PROP_KIND"] and all(n not in bpy.data.objects for n in names)
        check("breaking support removes a flower", gone, f"support {support_block} at {support}")
        ns["set_block"](support, support_block)              # restore the ground
        inv[ns["DROPS"].get(support_block, support_block)] -= 1

    # 7. gravity: a player dropped in the air lands on the ground
    ground = cols[(cx, cz)][0] + 1
    P["pos"], P["vy"], P["on_ground"] = [px, ground + 6.0, pz], 0.0, False
    for _ in range(180):
        ns["player_update"](1.0 / 60.0)
    check("gravity lands on the ground", P["on_ground"] and abs(P["pos"][1] - ground) < 1e-6,
          f"y={P['pos'][1]:.3f} ground={ground}")

    # 8. jump: rises about 1.1 m, then lands
    start = P["pos"][1]
    ns["player_update"](1.0 / 60.0, jump=True)
    peak = start
    for _ in range(90):
        ns["player_update"](1.0 / 60.0)
        peak = max(peak, P["pos"][1])
    check("jump rises about 1.1 m and lands", 0.9 < peak - start < 1.3 and P["on_ground"],
          f"peak +{peak - start:.2f} m")

    # 9. a two-block wall stops walking; the player cannot step over it
    base_y = int(P["pos"][1])
    wall = [(cx, base_y, cz + 2), (cx, base_y + 1, cz + 2)]
    saved = [(c, grid.get(c)) for c in wall]
    for c in wall:
        ns["set_block"](c, "stone")
    P["pos"], P["yaw"] = [cx + 0.5, float(base_y), cz + 0.5], 0.0
    for _ in range(180):
        ns["player_update"](1.0 / 60.0, fwd=1.0)
    check("a two-block wall stops the player", P["pos"][2] + ns["HALF"] <= cz + 2 + 1e-6,
          f"z={P['pos'][2]:.3f}, wall starts at z={cz + 2}")
    for c, b in saved:
        ns["set_block"](c, b)

    # 10. a world built from a region file (the test chunk), with the player spawned on it
    saved_cfg = dict(ns["CFG"])
    ns["CFG"].update(region_dir=region_dir, size_x=16, size_y=24, size_z=16,
                     region_x0=0, region_y0=60, region_z0=0)
    ns["build_world"]()
    ok_region = ns["GRID"].get((5, 12, 5)) == "oak_log" and ns["GRID"].get((3, 11, 3)) == "grass"
    check("world built from a region file", ok_region, f"voxels={len(ns['GRID'])}")
    ns["CFG"].clear()
    ns["CFG"].update(saved_cfg)

    passed = sum(results)
    print(f"[TEST] {passed}/{len(results)} passed")
    return all(results)


if __name__ == "__main__":
    ns = load({"__name__": "mc_world"})
    ns["parse_cli"](ns["CFG"])
    if "--selftest" in sys.argv:
        ns["CFG"]["out"] = None
        ns["build_world"]()
        sys.exit(0 if selftest(ns) else 1)
    ns["build_world"]()
