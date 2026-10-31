"""
Core of the Minecraft-style world: configuration, block table, terrain generation,
chunked meshing and block editing (break, place, raycast, props, inventory).

Shared-namespace module: run.py executes it together with the other mc modules.
Units: 1 Blender unit = 1 m = 1 block. Minecraft (x, y=up, z) maps to Blender (x, z, y).
"""

import math
import random
import statistics
import sys

import bmesh
import bpy
from mathutils import Matrix

CFG = dict(
    seed=1337,
    size_x=96, size_y=48, size_z=96,
    chunk=16,                           # chunk edge in blocks; each chunk is its own mesh
    sea_level=16,
    lava_level=3,
    water_top=0.889,                    # Minecraft liquid source height (8/9 of a block)
    bevel=0.03,                         # micro-bevel radius in metres
    displacement=0.015,                 # true displacement on solid blocks, metres (0 = off)
    texture_dir=None,                   # LabPBR folder: <name>.png, <name>_n.png, <name>_s.png
    region_dir=None,                    # Anvil region folder for an exact world (None = generated)
    region_x0=0, region_y0=60, region_z0=0,   # world coordinates of grid cell (0, 0, 0)
    view_transform="AgX",
    exposure=-1.0,
    sun_elevation=24.0,
    sun_rotation=30.0,
    fog_density=0.0008,
    samples=128,
    res=(1920, 1080),
    out=None,                           # absolute PNG path to render; None = no render
    clear_scene=True,                   # remove every object in the file first
)

# ----------------------------------------------------------------- world state (set by build_world)
GRID = {}          # (x, y, z) -> block name; air is absent
COLS = {}          # (x, z) -> (surface height, biome, top block)
EXTRA = {}         # prop anchors, tree and biome counts
MATS = {}          # block / prop name -> material
PROTOS = {}        # prop kind -> prototype mesh
COL = None         # collection holding the world
CHUNK_OBJS = {}    # (cx, cz) -> {"solid": Object, "shallow": ..., "deep": ..., "lava": ...}
PROP_REG = {}      # anchor cell -> [Object, ...] (props that can be removed)
PROP_KIND = {}     # anchor cell -> prop kind
INVENTORY = {}     # block name -> count
SELECTED = 0       # hotbar slot


def parse_cli(cfg):
    """Command-line overrides after '--': --out PATH --samples N --seed N --res W H --view NAME
    --region DIR --texture-dir DIR."""
    if "--" not in sys.argv:
        return cfg
    a = sys.argv[sys.argv.index("--") + 1:]
    simple = {"--out": "out", "--samples": "samples", "--seed": "seed", "--view": "view_transform",
              "--region": "region_dir", "--texture-dir": "texture_dir"}
    i = 0
    while i < len(a):
        if a[i] == "--res":
            cfg["res"] = (int(a[i + 1]), int(a[i + 2]))
            i += 3
        elif a[i] in simple:
            key = simple[a[i]]
            cfg[key] = int(a[i + 1]) if key in ("samples", "seed") else a[i + 1]
            i += 2
        else:
            i += 1
    return cfg


def _set_enum(owner, prop, *wanted):
    """Assign the first wanted identifier this Blender build accepts (enum lists change between
    versions and are filled lazily, so reading enum_items is unreliable)."""
    for w in wanted:
        try:
            setattr(owner, prop, w)
            return w
        except TypeError:
            continue
    return None


# ----------------------------------------------------------------- block table
STONE = (0.10, 0.10, 0.105)


def _ore(speck, density, emit=0.0):
    return dict(color=STONE, rough=0.8, bump=0.35, speck=speck, density=density, emit=emit)


# speck / density: a second colour sprinkled over the base (ores, bark, leaf highlights).
# emit: emission strength, limited to the speckles when speck is set.
BLOCKS = {
    "bedrock":       dict(color=(0.03, 0.03, 0.03), rough=0.95, bump=0.40,
                          speck=(0.09, 0.09, 0.09), density=0.30),
    "stone":         dict(color=STONE, rough=0.85, bump=0.35,
                          speck=(0.26, 0.25, 0.24), density=0.16),
    "dirt":          dict(color=(0.14, 0.08, 0.04), rough=0.95, bump=0.35,
                          speck=(0.24, 0.15, 0.08), density=0.25),
    "grass":         dict(color=(0.07, 0.24, 0.03), rough=0.80, bump=0.25, scale=18.0,
                          speck=(0.20, 0.42, 0.08), density=0.30),
    "sand":          dict(color=(0.30, 0.22, 0.11), rough=0.75, bump=0.15,
                          speck=(0.50, 0.40, 0.22), density=0.22),
    "sandstone":     dict(color=(0.40, 0.34, 0.20), rough=0.80, bump=0.20,
                          speck=(0.27, 0.21, 0.11), density=0.20),
    "gravel":        dict(color=(0.14, 0.13, 0.12), rough=0.95, bump=0.50, scale=40.0,
                          speck=(0.36, 0.34, 0.32), density=0.35),
    "marble":        dict(color=(0.78, 0.78, 0.76), rough=0.35, bump=0.12,
                          speck=(0.60, 0.60, 0.58), density=0.12),
    "snow":          dict(color=(0.78, 0.82, 0.88), rough=0.45, bump=0.10, sss=0.2,
                          sss_radius=(0.8, 0.85, 1.0), speck=(0.60, 0.70, 0.85), density=0.10),
    "oak_log":       dict(color=(0.13, 0.08, 0.04), rough=0.70, bump=0.40, scale=24.0,
                          speck=(0.04, 0.025, 0.015), density=0.30),
    "birch_log":     dict(color=(0.60, 0.59, 0.54), rough=0.60, bump=0.30, scale=24.0,
                          speck=(0.05, 0.045, 0.04), density=0.18),
    "spruce_log":    dict(color=(0.09, 0.055, 0.03), rough=0.70, bump=0.40, scale=24.0,
                          speck=(0.03, 0.02, 0.01), density=0.30),
    "oak_leaves":    dict(color=(0.04, 0.15, 0.02), rough=0.55, bump=0.20, scale=14.0,
                          sss=0.45, sss_radius=(0.9, 0.5, 0.15),
                          speck=(0.14, 0.32, 0.05), density=0.35),
    "birch_leaves":  dict(color=(0.16, 0.28, 0.04), rough=0.55, bump=0.20, scale=14.0,
                          sss=0.45, sss_radius=(0.9, 0.6, 0.15),
                          speck=(0.34, 0.46, 0.10), density=0.35),
    "spruce_leaves": dict(color=(0.02, 0.065, 0.03), rough=0.55, bump=0.20, scale=14.0,
                          sss=0.45, sss_radius=(0.7, 0.5, 0.15),
                          speck=(0.05, 0.12, 0.05), density=0.30),
    "coal_ore":      _ore((0.02, 0.02, 0.02), 0.12),
    "iron_ore":      _ore((0.62, 0.42, 0.30), 0.10),
    "gold_ore":      _ore((0.95, 0.68, 0.14), 0.09),
    "lapis_ore":     _ore((0.05, 0.15, 0.75), 0.09),
    "redstone_ore":  _ore((0.90, 0.05, 0.03), 0.12, emit=2.0),
    "diamond_ore":   _ore((0.30, 0.90, 0.95), 0.08, emit=1.2),
    "emerald_ore":   _ore((0.10, 0.85, 0.30), 0.07, emit=0.8),
}
BLOCK_ORDER = list(BLOCKS)
BIDX = {name: i for i, name in enumerate(BLOCK_ORDER)}
ORE_NAMES = [n for n in BLOCKS if n.endswith("_ore")]
STONE_LIKE = {"stone", "bedrock", *ORE_NAMES}
LIQUID = {"water", "lava"}
PLACEABLE = [n for n in BLOCK_ORDER if n != "bedrock"]
# What breaking a block gives back. Missing key = the block itself; None = nothing.
DROPS = {"grass": "dirt", "bedrock": None, "oak_leaves": None, "birch_leaves": None, "spruce_leaves": None}

D_BL = ((1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1))
UP = (0, 0, 1)


def empty_props():
    return {k: [] for k in ("tall_grass", "flower_yellow", "flower_red", "flower_blue",
                            "mushroom_red", "mushroom_brown", "boulder", "cactus", "dead_bush",
                            "sugar_cane", "lily_pad", "stalactite", "stalagmite", "torch")}


def _pick(rnd, table):
    r, acc = rnd.random(), 0.0
    for kind, p in table:
        acc += p
        if r < acc:
            return kind
    return None


# ----------------------------------------------------------------- noise (pure Python, seeded)
def _hash(ix, iy, iz, seed):
    n = (ix * 374761393 + iy * 668265263 + iz * 1442695041 + seed * 2654435761) & 0xFFFFFFFF
    n = ((n ^ (n >> 13)) * 1274126177) & 0xFFFFFFFF
    return ((n ^ (n >> 16)) & 0xFFFFFFFF) / 4294967295.0


def _vnoise(x, y, z, seed):
    x0, y0, z0 = math.floor(x), math.floor(y), math.floor(z)
    tx, ty, tz = (v - math.floor(v) for v in (x, y, z))
    tx, ty, tz = (t * t * (3.0 - 2.0 * t) for t in (tx, ty, tz))

    def h(dx, dy, dz):
        return _hash(x0 + dx, y0 + dy, z0 + dz, seed)

    def lerp(a, b, t):
        return a + (b - a) * t

    return lerp(
        lerp(lerp(h(0, 0, 0), h(1, 0, 0), tx), lerp(h(0, 1, 0), h(1, 1, 0), tx), ty),
        lerp(lerp(h(0, 0, 1), h(1, 0, 1), tx), lerp(h(0, 1, 1), h(1, 1, 1), tx), ty),
        tz,
    )


def _fbm(x, y, z, seed, octaves=3):
    total, amp, norm = 0.0, 1.0, 0.0
    for o in range(octaves):
        f = 2.0 ** o
        total += amp * _vnoise(x * f, y * f, z * f, seed + o * 101)
        norm += amp
        amp *= 0.5
    return total / norm


# ----------------------------------------------------------------- terrain generation
# The monument: a plateau with a cliff face toward the spawn, carrying the name in marble.
# Same numbers and font as web/js/world.js.
MON = dict(x0=6, width=84, z0=60, depth=8, top=38, ring=18, line_tops=[34, 26],
           lines=["MRINALL SAMAL", "EDITION"])
GLYPHS = {
    "M": ["#...#", "##.##", "#.#.#", "#.#.#", "#...#", "#...#", "#...#"],
    "R": ["####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"],
    "I": [".###.", "..#..", "..#..", "..#..", "..#..", "..#..", ".###."],
    "N": ["#...#", "##..#", "#.#.#", "#.#.#", "#..##", "#...#", "#...#"],
    "A": [".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
    "L": ["#....", "#....", "#....", "#....", "#....", "#....", "#####"],
    "S": [".####", "#....", "#....", ".###.", "....#", "....#", "####."],
    "E": ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
    "D": ["####.", "#...#", "#...#", "#...#", "#...#", "#...#", "####."],
    "T": ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "..#.."],
    "O": [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
}


def in_monument_area(x, z):
    return MON["x0"] - 2 <= x < MON["x0"] + MON["width"] + 2 and MON["z0"] - 2 <= z < MON["z0"] + MON["depth"]


def monument_cells():
    """Cells of the lettering on the front face (z = z0). 5x7 letters, one column apart,
    a space four columns wide, each line centred on the face."""
    cells = []
    for li, line in enumerate(MON["lines"]):
        width = sum(4 if ch == " " else 6 for ch in line) - 1
        cx = MON["x0"] + (MON["width"] - width) // 2
        for ch in line:
            if ch != " ":
                for r, row in enumerate(GLYPHS[ch]):
                    for c, bit in enumerate(row):
                        if bit == "#":
                            cells.append((cx + c, MON["line_tops"][li] - r, MON["z0"]))
            cx += 4 if ch == " " else 6
    return cells


def generate_world(cfg):
    """Seeded voxel grid. Keys are Minecraft (x, y, z), y up. Returns grid, cols, extra."""
    S, sx, sy, sz = cfg["seed"], cfg["size_x"], cfg["size_y"], cfg["size_z"]
    sea, lava_y = cfg["sea_level"], cfg["lava_level"]
    rnd = random.Random(S)
    grid = {}

    def sd(k):                                          # one well-separated seed per noise field
        return S * 1000 + k * 7919

    # heights: domain-warped hills, ridged mountain ranges, thin river channels
    heights = {}
    for x in range(sx):
        for z in range(sz):
            wx = x + 14.0 * (_fbm(x / 40.0, 0.0, z / 40.0, sd(1), 2) - 0.5)
            wz = z + 14.0 * (_fbm(x / 40.0, 3.0, z / 40.0, sd(2), 2) - 0.5)
            n = _fbm(wx / 38.0, 0.0, wz / 38.0, sd(0), 4)
            mtn = min(1.0, max(0.0, (_fbm(wx / 45.0, 40.0, wz / 45.0, sd(3), 2) - 0.5) / 0.12))
            ridge = 1.0 - abs(2.0 * _fbm(wx / 18.0, 70.0, wz / 18.0, sd(4), 3) - 1.0)
            h = 4.0 + n * 24.0 + mtn * (18.0 + 16.0 * ridge)
            if abs(_fbm(wx / 70.0, 110.0, wz / 70.0, sd(5), 3) - 0.5) < 0.006:
                h = min(h, sea - 3.0)                  # river channel, filled with water below
            heights[(x, z)] = max(2, min(sy - 6, int(h)))

    for x in range(MON["x0"] - 2, MON["x0"] + MON["width"] + 2):
        for z in range(MON["z0"] - 2, MON["z0"] + MON["depth"]):
            heights[(x, z)] = MON["top"] if z >= MON["z0"] else MON["ring"]

    # columns: biome and surface blocks. Steep slopes expose stone, low land becomes beach
    cols = {}
    for (x, z), h in heights.items():
        nbh = [heights.get((x + dx, z + dz), h) for dx, dz in ((1, 0), (-1, 0), (0, 1), (0, -1))]
        steep = max(abs(h - v) for v in nbh) >= 3
        t = _fbm(x / 55.0, 50.0, z / 55.0, sd(6), 2)
        m = _fbm(x / 55.0, 90.0, z / 55.0, sd(7), 2)
        if h < sea - 1:
            biome = "ocean"
        elif h > 27:
            biome = "mountain"
        elif t > 0.56 and m < 0.44:
            biome = "desert"
        elif m > 0.52:
            biome = "forest"
        else:
            biome = "plains"

        if biome == "ocean":
            top, sub = ("gravel" if h < sea - 4 else "sand"), "sand"
        elif sea - 1 <= h <= sea + 1:
            top, sub = "sand", "sand"
        elif biome == "desert":
            top, sub = "sand", "sandstone"
        elif biome == "mountain":
            top, sub = ("snow" if h >= 32 else "stone"), "stone"
        else:
            top, sub = ("stone", "stone") if steep else ("grass", "dirt")
        cols[(x, z)] = (h, biome, top)

        for y in range(h + 1):
            if y == 0:
                grid[(x, y, z)] = "bedrock"
            elif y == h:
                grid[(x, y, z)] = top
            elif y >= h - 3:
                grid[(x, y, z)] = sub
            else:
                grid[(x, y, z)] = "stone"

    for cell in monument_cells():
        grid[cell] = "marble"

    # ores: one hash per stone voxel, cumulative probability bands
    ORES = [("coal_ore", 0.035, 40), ("iron_ore", 0.020, 28), ("redstone_ore", 0.008, 16),
            ("lapis_ore", 0.004, 14), ("gold_ore", 0.004, 14), ("diamond_ore", 0.0025, 10),
            ("emerald_ore", 0.0015, 36, "mountain")]
    for (x, y, z), b in list(grid.items()):
        if b != "stone":
            continue
        r, acc, biome = _hash(x, y, z, sd(9)), 0.0, cols[(x, z)][1]
        for ore, p, ymax, *only in ORES:
            if y > ymax or (only and only[0] != biome):
                continue
            acc += p
            if r < acc:
                grid[(x, y, z)] = ore
                break

    # caves: 3D noise carve; cave floors at or below lava_level fill with lava
    carved = []
    for (x, y, z), b in list(grid.items()):
        if b == "bedrock" or y < 2 or y > cols[(x, z)][0] - 4 or in_monument_area(x, z):
            continue
        if _fbm(x / 9.0, y / 7.0, z / 9.0, sd(8), 2) > 0.60:
            if y <= lava_y:
                grid[(x, y, z)] = "lava"
            else:
                del grid[(x, y, z)]
                carved.append((x, y, z))

    props = empty_props()
    for x, y, z in carved:                              # cave decorations on carved cells
        if (x, y, z) in grid:
            continue
        if grid.get((x, y + 1, z)) in STONE_LIKE and rnd.random() < 0.04:
            props["stalactite"].append((x, y + 1, z))
        if grid.get((x, y - 1, z)) in STONE_LIKE and rnd.random() < 0.04:
            props["stalagmite"].append((x, y, z))

    # water fills everything below sea level
    for (x, z), (h, _, _) in cols.items():
        for y in range(h + 1, sea + 1):
            grid[(x, y, z)] = "water"

    # trees: oak, birch and spruce on grass
    trees = 0
    for (x, z), (h, biome, top) in cols.items():
        if top != "grass" or h < sea + 1 or not (3 <= x < sx - 3 and 3 <= z < sz - 3):
            continue
        if biome == "forest":
            if rnd.random() > 0.14:
                continue
            kind = _pick(rnd, [("oak", 0.55), ("birch", 0.30), ("spruce", 0.15)])
        else:
            if rnd.random() > 0.016:
                continue
            kind = _pick(rnd, [("oak", 0.7), ("birch", 0.3)])
        {"oak": _oak, "birch": _birch, "spruce": _spruce}[kind](grid, rnd, x, h, z)
        trees += 1

    # surface props
    GRASS_PLAINS = [("torch", 0.006), ("flower_yellow", 0.030), ("flower_red", 0.020),
                    ("flower_blue", 0.012), ("tall_grass", 0.30), ("boulder", 0.003)]
    GRASS_FOREST = [("mushroom_red", 0.040), ("mushroom_brown", 0.050), ("tall_grass", 0.22),
                    ("boulder", 0.004), ("flower_blue", 0.008)]
    STONE_TOP = [("boulder", 0.012)]
    DESERT_SAND = [("cactus", 0.018), ("dead_bush", 0.020)]
    for (x, z), (h, biome, top) in cols.items():
        if (x, h + 1, z) in grid or grid.get((x, h, z)) is None:
            continue
        near_water = any(grid.get((x + dx, h, z + dz)) == "water"      # water beside the sand, same level
                         for dx, dz in ((1, 0), (-1, 0), (0, 1), (0, -1)))
        if top == "sand" and biome != "desert":
            if near_water and h >= sea and rnd.random() < 0.12:
                props["sugar_cane"].append((x, h + 1, z))
            continue
        if top == "grass":
            table = GRASS_FOREST if biome == "forest" else GRASS_PLAINS
        elif top == "stone":
            table = STONE_TOP
        elif top == "sand" and biome == "desert":
            table = DESERT_SAND
        else:
            table = []
        kind = _pick(rnd, table) if table else None
        if kind:
            props[kind].append((x, h + 1, z))

    for (x, z), (h, biome, top) in cols.items():     # lily pads on the open water surface
        if h < sea - 1 and grid.get((x, sea, z)) == "water" and (x, sea + 1, z) not in grid:
            if rnd.random() < 0.015:
                props["lily_pad"].append((x, sea, z))

    biomes = {}
    for _, biome, _ in cols.values():
        biomes[biome] = biomes.get(biome, 0) + 1
    return grid, cols, {"props": props, "trees": trees, "biomes": biomes}


def _oak(grid, rnd, x, h, z):
    trunk = rnd.randint(4, 6)
    for y in range(h + 1, h + 1 + trunk):
        grid[(x, y, z)] = "oak_log"
    top = h + trunk
    for dy in range(-2, 2):
        r = 2 if dy < 0 else 1
        for dx in range(-r, r + 1):
            for dz in range(-r, r + 1):
                if abs(dx) == r and abs(dz) == r and rnd.random() < 0.5:
                    continue
                grid.setdefault((x + dx, top + dy, z + dz), "oak_leaves")
    grid.setdefault((x, top + 2, z), "oak_leaves")


def _birch(grid, rnd, x, h, z):
    trunk = rnd.randint(6, 8)
    for y in range(h + 1, h + 1 + trunk):
        grid[(x, y, z)] = "birch_log"
    top = h + trunk
    for dy in range(-2, 2):
        r = 2 if dy in (-2, -1) else 1
        for dx in range(-r, r + 1):
            for dz in range(-r, r + 1):
                if abs(dx) == r and abs(dz) == r and rnd.random() < 0.5:
                    continue
                grid.setdefault((x + dx, top + dy, z + dz), "birch_leaves")
    grid.setdefault((x, top + 2, z), "birch_leaves")


def _spruce(grid, rnd, x, h, z):
    top = h + rnd.randint(7, 9)
    for y in range(h + 1, top + 1):
        grid[(x, y, z)] = "spruce_log"
    for y in range(h + 2, top + 2):
        r = min(3, (top + 2 - y) // 2)                 # tiers widen toward the base
        for dx in range(-r, r + 1):
            for dz in range(-r, r + 1):
                if abs(dx) + abs(dz) <= r + 1:
                    grid.setdefault((x + dx, y, z + dz), "spruce_leaves")


def compute_columns(grid, cfg):
    """Surface height, biome and top block per column, for worlds that come from elsewhere."""
    cols = {}
    for x in range(cfg["size_x"]):
        for z in range(cfg["size_z"]):
            cols[(x, z)] = (0, "plains", None)
            for y in range(cfg["size_y"] - 1, -1, -1):
                b = grid.get((x, y, z))
                if b is not None and b not in LIQUID:
                    cols[(x, z)] = (y, "plains", b)
                    break
    return cols


# ----------------------------------------------------------------- geometry helpers
def _quad(base, d, h=1.0):
    """Unit face with outward normal d (Blender space), wound CCW seen from outside.
    Corners above the cell base are clamped to h, so liquid sheets sit below the block top."""
    ax = next(i for i in range(3) if d[i])
    u, v = [i for i in range(3) if i != ax]
    o = [float(c) for c in base]
    if d[ax] > 0:
        o[ax] += 1.0
    pts = []
    for a, b in ((0, 0), (1, 0), (1, 1), (0, 1)):
        p = list(o)
        p[u] += a
        p[v] += b
        if p[2] > base[2]:
            p[2] = base[2] + h
        pts.append(p)
    e1 = [pts[1][i] - pts[0][i] for i in range(3)]
    e2 = [pts[2][i] - pts[0][i] for i in range(3)]
    n = (e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0])
    if sum(n[i] * d[i] for i in range(3)) < 0:
        pts.reverse()
    return pts


def _mesh_object(name, quads, materials, col):
    """quads: [(material_index, four corners)]. UVs are the in-plane world coordinates,
    so one texture tile = one block and noise is continuous across the world."""
    if not quads:
        return None
    index, verts, faces, mat_ids, uvs = {}, [], [], [], []
    for mi, quad in quads:
        ax = next(i for i in range(3) if quad[0][i] == quad[1][i] == quad[2][i] == quad[3][i])
        uv_axes = [i for i in range(3) if i != ax]
        face = []
        for c in quad:
            key = tuple(c)
            if key not in index:
                index[key] = len(verts)
                verts.append(key)
            face.append(index[key])
            uvs += (c[uv_axes[0]], c[uv_axes[1]])
        faces.append(face)
        mat_ids.append(mi)
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.polygons.foreach_set("material_index", mat_ids)
    me.uv_layers.new(name="UVMap").data.foreach_set("uv", uvs)
    for m in materials:
        me.materials.append(m)
    me.update()
    ob = bpy.data.objects.new(name, me)
    col.objects.link(ob)
    return ob


def _box(bm, size, center):
    ret = bmesh.ops.create_cube(bm, size=1.0)
    m = Matrix.Translation(center) @ Matrix.Diagonal((size[0], size[1], size[2], 1.0))
    bmesh.ops.transform(bm, matrix=m, verts=ret["verts"])


# ----------------------------------------------------------------- chunked meshing
def in_bounds(c):
    return 0 <= c[0] < CFG["size_x"] and 0 <= c[1] < CFG["size_y"] and 0 <= c[2] < CFG["size_z"]


def chunk_of(x, z):
    return (x // CFG["chunk"], z // CFG["chunk"])


def solid_at(c):
    b = GRID.get(c)
    return b is not None and b not in LIQUID


def build_chunk_quads(cx, cz):
    cs = CFG["chunk"]
    sea, top_y = CFG["sea_level"], CFG["water_top"]
    solid, shallow, deep, lava = [], [], [], []
    for x in range(cx * cs, min(cx * cs + cs, CFG["size_x"])):
        for z in range(cz * cs, min(cz * cs + cs, CFG["size_z"])):
            surface = COLS[(x, z)][0]
            for y in range(CFG["size_y"]):
                b = GRID.get((x, y, z))
                if b is None:
                    continue
                base = (x, z, y)                       # MC (x, y, z) -> Blender (x, z, y)
                if b in LIQUID:
                    if b == "lava":
                        bucket = lava
                    else:
                        bucket = deep if sea - surface > 2 else shallow
                    for d in D_BL:
                        if d != (0, 0, -1) and GRID.get((x + d[0], y + d[2], z + d[1])) is None:
                            bucket.append((0, _quad(base, d, top_y)))
                    continue
                for d in D_BL:                         # MC offset for Blender dir d is (dx, dz, dy)
                    nb = GRID.get((x + d[0], y + d[2], z + d[1]))
                    if nb is None or nb in LIQUID:
                        name = "dirt" if b == "grass" and d != UP else b   # grass only on top
                        solid.append((BIDX[name], _quad(base, d)))
    return solid, shallow, deep, lava


def _enable_adaptive(ob):
    """Cycles adaptive subdivision for true displacement. Viewport levels stay at 0, so the
    live viewport is not slowed; the render subdivides only where the surface is visible."""
    mod = ob.modifiers.new("MC_adaptive", "SUBSURF")
    mod.levels = 0
    mod.render_levels = 0
    mod.use_adaptive_subdivision = True


def rebuild_chunk(cx, cz):
    for ob in CHUNK_OBJS.pop((cx, cz), {}).values():
        me = ob.data
        bpy.data.objects.remove(ob, do_unlink=True)
        bpy.data.meshes.remove(me)
    solid, shallow, deep, lava = build_chunk_quads(cx, cz)
    tag = f"{cx}_{cz}"
    objs = {
        "solid": _mesh_object(f"MC_solid_{tag}", solid, [MATS[n] for n in BLOCK_ORDER], COL),
        "shallow": _mesh_object(f"MC_water_shallow_{tag}", shallow, [MATS["water_shallow"]], COL),
        "deep": _mesh_object(f"MC_water_deep_{tag}", deep, [MATS["water_deep"]], COL),
        "lava": _mesh_object(f"MC_lava_{tag}", lava, [MATS["lava"]], COL),
    }
    objs = {k: v for k, v in objs.items() if v is not None}
    if "solid" in objs and CFG["displacement"] > 0:
        _enable_adaptive(objs["solid"])
    CHUNK_OBJS[(cx, cz)] = objs


def rebuild_all_chunks():
    cs = CFG["chunk"]
    for cx in range((CFG["size_x"] + cs - 1) // cs):
        for cz in range((CFG["size_z"] + cs - 1) // cs):
            rebuild_chunk(cx, cz)


# ----------------------------------------------------------------- editing: break, place, raycast
def _refresh_column(x, z):
    biome = COLS[(x, z)][1]
    for y in range(CFG["size_y"] - 1, -1, -1):
        b = GRID.get((x, y, z))
        if b is not None and b not in LIQUID:
            COLS[(x, z)] = (y, biome, b)
            return
    COLS[(x, z)] = (0, biome, None)


def set_block(c, name):
    """Set a cell to a block name (None = air), rebuild the chunks it touches, drop orphaned props."""
    if not in_bounds(c):
        return False
    if name is None:
        GRID.pop(c, None)
    else:
        GRID[c] = name
    _refresh_column(c[0], c[2])
    dirty = {chunk_of(c[0], c[2])}
    for d in D_BL:                                     # neighbours' exposed faces change too
        n = (c[0] + d[0], c[1] + d[2], c[2] + d[1])
        if in_bounds(n):
            dirty.add(chunk_of(n[0], n[2]))
    for cx, cz in dirty:
        rebuild_chunk(cx, cz)
    drop_orphan_props(c)
    return True


def break_block(c):
    b = GRID.get(c)
    if b is None or b in LIQUID or b == "bedrock":
        return None
    set_block(c, None)
    drop = DROPS.get(b, b)
    if drop:
        INVENTORY[drop] = INVENTORY.get(drop, 0) + 1
    return b


def place_block(c, name):
    if not in_bounds(c) or INVENTORY.get(name, 0) <= 0:
        return False
    cur = GRID.get(c)
    if cur is not None and cur not in LIQUID:          # occupied; placing into water/lava replaces it
        return False
    set_block(c, name)
    INVENTORY[name] -= 1
    return True


def raycast(origin, direction, max_dist=5.0):
    """Amanatides-Woo voxel walk through GRID. origin and direction are Minecraft coordinates,
    direction must be unit length. Returns (cell, face normal, distance) of the first solid
    block, or None. Liquids and props are not hit."""
    ox, oy, oz = origin
    dx, dy, dz = direction
    ix, iy, iz = math.floor(ox), math.floor(oy), math.floor(oz)
    inf = float("inf")
    sx_ = 1 if dx > 0 else -1
    sy_ = 1 if dy > 0 else -1
    sz_ = 1 if dz > 0 else -1
    tdx = abs(1.0 / dx) if dx else inf
    tdy = abs(1.0 / dy) if dy else inf
    tdz = abs(1.0 / dz) if dz else inf
    tmx = ((ix + (1 if dx > 0 else 0) - ox) / dx) if dx else inf
    tmy = ((iy + (1 if dy > 0 else 0) - oy) / dy) if dy else inf
    tmz = ((iz + (1 if dz > 0 else 0) - oz) / dz) if dz else inf
    t, normal = 0.0, (0, 0, 0)
    if solid_at((ix, iy, iz)):
        return (ix, iy, iz), normal, 0.0
    while t <= max_dist:
        if tmx < tmy and tmx < tmz:
            t = tmx
            tmx += tdx
            ix += sx_
            normal = (-sx_, 0, 0)
        elif tmy < tmz:
            t = tmy
            tmy += tdy
            iy += sy_
            normal = (0, -sy_, 0)
        else:
            t = tmz
            tmz += tdz
            iz += sz_
            normal = (0, 0, -sz_)
        if t > max_dist:
            break
        if solid_at((ix, iy, iz)):
            return (ix, iy, iz), normal, t
    return None


def register_prop(anchor, kind, objs):
    PROP_REG.setdefault(anchor, []).extend(objs)
    PROP_KIND[anchor] = kind


def remove_prop(anchor):
    for ob in PROP_REG.pop(anchor, []):
        bpy.data.objects.remove(ob, do_unlink=True)
    PROP_KIND.pop(anchor, None)


def drop_orphan_props(c):
    """Props stand on a block (or in a cave, hanging from one). Remove them when that support
    goes, and when a block is placed into their cell."""
    for a in (c, (c[0], c[1] + 1, c[2]), (c[0], c[1] - 1, c[2])):
        kind = PROP_KIND.get(a)
        if kind is None:
            continue
        support = a if kind == "stalactite" else (a[0], a[1] - 1, a[2])
        occupied = a == c and GRID.get(c) is not None and kind not in ("lily_pad", "stalactite")
        if occupied or GRID.get(support) is None:
            remove_prop(a)


def init_inventory(count=64):
    global INVENTORY
    INVENTORY = {name: count for name in PLACEABLE}
