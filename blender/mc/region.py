"""
Exact-world import from Minecraft Java Anvil region files (.mca, format 1.18+).

Reads chunk NBT (zlib or gzip), unpacks each section's block palette and fills the same voxel
grid the generator produces. Block names map to this pipeline's block table; anything the map
does not know becomes stone, and the count is reported.

Only the block layer is read: props (grass, flowers, ...) are dropped, liquids keep their type.
Tested on files written by write_test_region() below. Not yet tested against a real save.
"""

import gzip
import os
import struct
import zlib

# Minecraft block id -> block name in this pipeline. None = no block (air or a prop we do not model).
MC_NAME_MAP = {
    "minecraft:air": None, "minecraft:cave_air": None, "minecraft:void_air": None,
    "minecraft:grass_block": "grass", "minecraft:dirt": "dirt", "minecraft:coarse_dirt": "dirt",
    "minecraft:podzol": "dirt", "minecraft:rooted_dirt": "dirt", "minecraft:mud": "dirt",
    "minecraft:stone": "stone", "minecraft:deepslate": "stone", "minecraft:andesite": "stone",
    "minecraft:diorite": "stone", "minecraft:granite": "stone", "minecraft:tuff": "stone",
    "minecraft:calcite": "snow", "minecraft:cobblestone": "stone", "minecraft:bedrock": "bedrock",
    "minecraft:sand": "sand", "minecraft:red_sand": "sand", "minecraft:sandstone": "sandstone",
    "minecraft:red_sandstone": "sandstone", "minecraft:gravel": "gravel",
    "minecraft:snow_block": "snow", "minecraft:snow": "snow", "minecraft:ice": "snow",
    "minecraft:oak_log": "oak_log", "minecraft:oak_wood": "oak_log",
    "minecraft:birch_log": "birch_log", "minecraft:birch_wood": "birch_log",
    "minecraft:spruce_log": "spruce_log", "minecraft:spruce_wood": "spruce_log",
    "minecraft:oak_leaves": "oak_leaves", "minecraft:birch_leaves": "birch_leaves",
    "minecraft:spruce_leaves": "spruce_leaves",
    "minecraft:coal_ore": "coal_ore", "minecraft:deepslate_coal_ore": "coal_ore",
    "minecraft:iron_ore": "iron_ore", "minecraft:deepslate_iron_ore": "iron_ore",
    "minecraft:gold_ore": "gold_ore", "minecraft:deepslate_gold_ore": "gold_ore",
    "minecraft:lapis_ore": "lapis_ore", "minecraft:deepslate_lapis_ore": "lapis_ore",
    "minecraft:redstone_ore": "redstone_ore", "minecraft:deepslate_redstone_ore": "redstone_ore",
    "minecraft:diamond_ore": "diamond_ore", "minecraft:deepslate_diamond_ore": "diamond_ore",
    "minecraft:emerald_ore": "emerald_ore", "minecraft:deepslate_emerald_ore": "emerald_ore",
    "minecraft:water": "water", "minecraft:lava": "lava",
}
PROP_WORDS = ("grass", "fern", "flower", "tulip", "orchid", "allium", "dandelion", "poppy",
              "mushroom", "vine", "sapling", "torch", "lantern", "sugar_cane", "bamboo")


def map_block(mc_name, unknown):
    if mc_name in MC_NAME_MAP:
        return MC_NAME_MAP[mc_name]
    base = mc_name.split(":")[-1]
    if any(w in base for w in PROP_WORDS):
        return None
    unknown[mc_name] = unknown.get(mc_name, 0) + 1
    return "stone"


# ----------------------------------------------------------------- NBT reader
def _read_value(buf, pos, tag):
    if tag == 1:
        return struct.unpack_from(">b", buf, pos)[0], pos + 1
    if tag == 2:
        return struct.unpack_from(">h", buf, pos)[0], pos + 2
    if tag == 3:
        return struct.unpack_from(">i", buf, pos)[0], pos + 4
    if tag == 4:
        return struct.unpack_from(">q", buf, pos)[0], pos + 8
    if tag == 5:
        return struct.unpack_from(">f", buf, pos)[0], pos + 4
    if tag == 6:
        return struct.unpack_from(">d", buf, pos)[0], pos + 8
    if tag == 7:
        n = struct.unpack_from(">i", buf, pos)[0]
        return list(buf[pos + 4:pos + 4 + n]), pos + 4 + n
    if tag == 8:
        n = struct.unpack_from(">H", buf, pos)[0]
        return buf[pos + 2:pos + 2 + n].decode("utf-8"), pos + 2 + n
    if tag == 9:
        elem = buf[pos]
        n = struct.unpack_from(">i", buf, pos + 1)[0]
        pos += 5
        items = []
        for _ in range(n):
            item, pos = _read_value(buf, pos, elem)
            items.append(item)
        return items, pos
    if tag == 10:
        out = {}
        while True:
            t = buf[pos]
            pos += 1
            if t == 0:
                return out, pos
            name, pos = _read_value(buf, pos, 8)
            out[name], pos = _read_value(buf, pos, t)
    if tag == 11:
        n = struct.unpack_from(">i", buf, pos)[0]
        return list(struct.unpack_from(f">{n}i", buf, pos + 4)), pos + 4 + 4 * n
    if tag == 12:
        n = struct.unpack_from(">i", buf, pos)[0]
        return list(struct.unpack_from(f">{n}q", buf, pos + 4)), pos + 4 + 8 * n
    raise ValueError(f"unknown NBT tag {tag}")


def read_nbt(data):
    """Parse a root NBT compound. Returns the compound (the root name is dropped)."""
    name_len = struct.unpack_from(">H", data, 1)[0]
    value, _ = _read_value(data, 3 + name_len, 10)
    return value


# ----------------------------------------------------------------- region reader
def read_chunk(region_dir, cx, cz):
    """Chunk NBT for absolute chunk coordinates (cx, cz), or None if the chunk is not saved."""
    path = os.path.join(region_dir, f"r.{cx >> 5}.{cz >> 5}.mca")
    if not os.path.exists(path):
        return None
    with open(path, "rb") as f:
        header = f.read(4096)
        idx = 4 * ((cx & 31) + (cz & 31) * 32)
        loc = struct.unpack_from(">I", header, idx)[0]
        if loc == 0:
            return None
        f.seek((loc >> 8) * 4096)
        length = struct.unpack(">I", f.read(4))[0]
        comp = f.read(1)[0]
        payload = f.read(length - 1)
    if comp == 1:
        raw = gzip.decompress(payload)
    elif comp == 2:
        raw = zlib.decompress(payload)
    elif comp == 3:
        raw = payload
    else:
        raise ValueError(f"unsupported chunk compression {comp}")
    return read_nbt(raw)


def _unpack_indices(longs, palette_len):
    bits = max(4, (palette_len - 1).bit_length())
    per = 64 // bits
    mask = (1 << bits) - 1
    out = []
    for v in longs:
        u = v & 0xFFFFFFFFFFFFFFFF
        for k in range(per):
            out.append((u >> (k * bits)) & mask)
    return out[:4096]


def load_region_grid(cfg):
    """Read the region window (region_x0/y0/z0, size_x/y/z) into a voxel grid."""
    sx, sy, sz = cfg["size_x"], cfg["size_y"], cfg["size_z"]
    x0, y0, z0 = cfg["region_x0"], cfg["region_y0"], cfg["region_z0"]
    grid, unknown, chunks = {}, {}, 0
    for cx in range(x0 // 16, (x0 + sx - 1) // 16 + 1):
        for cz in range(z0 // 16, (z0 + sz - 1) // 16 + 1):
            chunk = read_chunk(cfg["region_dir"], cx, cz)
            if chunk is None:
                continue
            chunks += 1
            for sec in chunk.get("sections", []):
                base_y = sec["Y"] * 16
                if base_y + 15 < y0 or base_y > y0 + sy - 1:
                    continue
                states = sec.get("block_states", {})
                palette = states.get("palette", [])
                names = [map_block(p["Name"], unknown) for p in palette]
                if len(palette) == 1:
                    indices = [0] * 4096
                else:
                    indices = _unpack_indices(states["data"], len(palette))
                for i, pi in enumerate(indices):
                    name = names[pi]
                    if name is None:
                        continue
                    gx = cx * 16 + (i & 15) - x0
                    gz = cz * 16 + ((i >> 4) & 15) - z0
                    gy = base_y + (i >> 8) - y0
                    if 0 <= gx < sx and 0 <= gy < sy and 0 <= gz < sz:
                        grid[(gx, gy, gz)] = name
    if unknown:
        print("[MC region] unmapped block ids (imported as stone):", unknown)
    print(f"[MC region] chunks read={chunks} blocks={len(grid)}")
    return grid


# ----------------------------------------------------------------- NBT writer and test region
def _w_payload(tag, value):
    if tag == 1:
        return struct.pack(">b", value)
    if tag == 3:
        return struct.pack(">i", value)
    if tag == 4:
        return struct.pack(">q", value)
    if tag == 7:
        return struct.pack(">i", len(value)) + bytes(value)
    if tag == 8:
        b = value.encode("utf-8")
        return struct.pack(">H", len(b)) + b
    if tag == 9:
        elem, items = value
        return bytes([elem]) + struct.pack(">i", len(items)) + b"".join(_w_payload(elem, i) for i in items)
    if tag == 10:
        out = b""
        for name, (t, v) in value.items():
            out += bytes([t]) + _w_payload(8, name) + _w_payload(t, v)
        return out + b"\x00"
    if tag == 12:
        return struct.pack(">i", len(value)) + b"".join(struct.pack(">q", v) for v in value)
    raise ValueError(f"writer does not support tag {tag}")


def write_test_region(region_dir, cx, cz, y0):
    """Write one region file with one chunk whose blocks are known, for the reader test.
    Section Y=3 is all stone, Y=4 is stone below world y 71, grass at 71, an oak log at (5, 72, 5),
    air above. Section Y=5 is all air. Layout follows the 1.18+ palette/data format."""
    os.makedirs(region_dir, exist_ok=True)
    stone_top = 70
    sec4 = []
    for ly in range(16):
        for lz in range(16):
            for lx in range(16):
                wy = 64 + ly
                if wy <= stone_top:
                    name = 1
                elif wy == stone_top + 1:
                    name = 2
                elif wy == 72 and lx == 5 and lz == 5:
                    name = 3
                else:
                    name = 0
                sec4.append(name)
    bits = 4
    per = 64 // bits
    longs = []
    for start in range(0, 4096, per):
        v = 0
        for k, idx in enumerate(sec4[start:start + per]):
            v |= idx << (k * bits)
        longs.append(v - (1 << 64) if v >= (1 << 63) else v)
    palette4 = [{"Name": n} for n in ("minecraft:air", "minecraft:stone", "minecraft:grass_block", "minecraft:oak_log")]
    sections = [
        {"Y": (1, 3), "block_states": (10, {"palette": (9, (10, [{"Name": (8, "minecraft:stone")}]))})},
        {"Y": (1, 4), "block_states": (10, {
            "palette": (9, (10, [{"Name": (8, p["Name"])} for p in palette4])),
            "data": (12, longs)})},
        {"Y": (1, 5), "block_states": (10, {"palette": (9, (10, [{"Name": (8, "minecraft:air")}]))})},
    ]
    root = {"DataVersion": (3, 3700), "sections": (9, (10, sections))}
    payload = _w_payload(10, root)
    raw = b"\x0a" + _w_payload(8, "") + payload
    comp = zlib.compress(raw)
    blob = struct.pack(">I", len(comp) + 1) + bytes([2]) + comp
    blob += b"\x00" * ((-len(blob)) % 4096)
    sectors = len(blob) // 4096
    header = bytearray(8192)
    loc_offset = 2                                     # first chunk payload starts at sector 2
    idx = 4 * ((cx & 31) + (cz & 31) * 32)
    struct.pack_into(">I", header, idx, (loc_offset << 8) | sectors)
    path = os.path.join(region_dir, f"r.{cx >> 5}.{cz >> 5}.mca")
    with open(path, "wb") as f:
        f.write(bytes(header) + blob)
    return path


def test_region_reader(region_dir):
    """Round-trip check: write a known chunk, read it back, compare voxels. Returns (ok, detail)."""
    write_test_region(region_dir, 0, 0, 60)
    cfg = dict(size_x=16, size_y=24, size_z=16, region_x0=0, region_y0=60, region_z0=0, region_dir=region_dir)
    grid = load_region_grid(cfg)
    expect = {
        (3, 5, 3): "stone",          # world y 65, below the surface
        (3, 11, 3): "grass",         # world y 71, surface
        (5, 12, 5): "oak_log",       # world y 72, the test log
        (3, 13, 3): None,            # world y 73, air
        (3, 0, 3): "stone",          # world y 60, stone section
    }
    bad = [(c, grid.get(c), want) for c, want in expect.items() if grid.get(c) != want]
    return (not bad), (bad or f"{len(expect)} cells match")
