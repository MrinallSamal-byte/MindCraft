// World logic, no DOM and no three.js: terrain generation (a port of blender/mc/core.py, so the same
// seed gives the same world), block editing, raycast, inventory and player physics.
// Minecraft coordinates throughout: x, y = up, z. The renderer maps them straight onto three.js.

import { PyRandom } from "./random.js";

export const CONFIG = {
  seed: 1337,
  sizeX: 96, sizeY: 48, sizeZ: 96,
  chunk: 16,
  seaLevel: 16,
  lavaLevel: 3,
};

export const LIQUID = new Set(["water", "lava"]);
export const PLACEABLE = [
  "stone", "dirt", "grass", "sand", "sandstone", "gravel", "snow",
  "marble", "oak_log", "birch_log", "spruce_log", "oak_leaves", "birch_leaves", "spruce_leaves",
  "coal_ore", "iron_ore", "gold_ore", "lapis_ore", "redstone_ore", "diamond_ore", "emerald_ore",
];
export const HOTBAR = ["stone", "dirt", "grass", "oak_log", "oak_leaves", "sand", "sandstone", "gravel", "snow"];
const ORE_NAMES = PLACEABLE.filter((n) => n.endsWith("_ore"));
const STONE_LIKE = new Set(["stone", "bedrock", ...ORE_NAMES]);
// Breaking a block gives back this item. Missing key = the block itself; null = nothing.
const DROPS = { grass: "dirt", bedrock: null, oak_leaves: null, birch_leaves: null, spruce_leaves: null };
const D6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

// The monument: a plateau with a cliff face toward the spawn, carrying the name in marble.
// The same numbers and font are in blender/mc/core.py.
export const MONUMENT = { x0: 6, width: 84, z0: 60, depth: 8, top: 38, ring: 18, lineTops: [34, 26],
  lines: ["MRINALL SAMAL", "EDITION"] };
const GLYPHS = {
  M: ["#...#", "##.##", "#.#.#", "#.#.#", "#...#", "#...#", "#...#"],
  R: ["####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"],
  I: [".###.", "..#..", "..#..", "..#..", "..#..", "..#..", ".###."],
  N: ["#...#", "##..#", "#.#.#", "#.#.#", "#..##", "#...#", "#...#"],
  A: [".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  L: ["#....", "#....", "#....", "#....", "#....", "#....", "#####"],
  S: [".####", "#....", "#....", ".###.", "....#", "....#", "####."],
  E: ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
  D: ["####.", "#...#", "#...#", "#...#", "#...#", "#...#", "####."],
  T: ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "..#.."],
  O: [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
};

const inMonumentArea = (x, z) =>
  x >= MONUMENT.x0 - 2 && x < MONUMENT.x0 + MONUMENT.width + 2 && z >= MONUMENT.z0 - 2 && z < MONUMENT.z0 + MONUMENT.depth;

// Cells of the lettering on the monument's front face (z = z0). Letters are 5x7 with one
// column between them; a space is four columns wide. The line is centred on the face.
export function monumentCells() {
  const cells = [];
  MONUMENT.lines.forEach((line, li) => {
    const width = [...line].reduce((w, ch) => w + (ch === " " ? 4 : 6), 0) - 1;
    let cx = MONUMENT.x0 + Math.floor((MONUMENT.width - width) / 2);
    for (const ch of line) {
      if (ch !== " ") {
        const g = GLYPHS[ch];
        for (let r = 0; r < 7; r++) {
          for (let c = 0; c < 5; c++) {
            if (g[r][c] === "#") cells.push([cx + c, MONUMENT.lineTops[li] - r, MONUMENT.z0]);
          }
        }
      }
      cx += ch === " " ? 4 : 6;
    }
  });
  return cells;
}

// Player: same numbers as blender/mc/character.py
export const PLAYER_CONST = {
  halfWidth: 0.3, height: 1.8, eye: 1.62,
  walk: 4.3, sprint: 5.6, jumpV: 8.4, gravity: 32.0, reach: 5.0, swingTime: 0.3,
};

// ----------------------------------------------------------------- noise (same arithmetic as core.py)
function hash(ix, iy, iz, seed) {
  let n = (ix * 374761393 + iy * 668265263 + iz * 1442695041 + seed * 2654435761) >>> 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function vnoise(x, y, z, seed) {
  const x0 = Math.floor(x), y0 = Math.floor(y), z0 = Math.floor(z);
  let tx = x - x0, ty = y - y0, tz = z - z0;
  tx = tx * tx * (3.0 - 2.0 * tx);
  ty = ty * ty * (3.0 - 2.0 * ty);
  tz = tz * tz * (3.0 - 2.0 * tz);
  const L = (a, b, t) => a + (b - a) * t;
  const h = (dx, dy, dz) => hash(x0 + dx, y0 + dy, z0 + dz, seed);
  return L(
    L(L(h(0, 0, 0), h(1, 0, 0), tx), L(h(0, 1, 0), h(1, 1, 0), tx), ty),
    L(L(h(0, 0, 1), h(1, 0, 1), tx), L(h(0, 1, 1), h(1, 1, 1), tx), ty),
    tz,
  );
}

function fbm(x, y, z, seed, octaves = 3) {
  let total = 0, amp = 1, norm = 0;
  for (let o = 0; o < octaves; o++) {
    const f = 2 ** o;
    total += amp * vnoise(x * f, y * f, z * f, seed + o * 101);
    norm += amp;
    amp *= 0.5;
  }
  return total / norm;
}

// Exposed for the tests: the noise functions must match blender/mc/core.py bit for bit.
export const noise = { hash, vnoise, fbm };

// ----------------------------------------------------------------- grid keys
// Blocks live in a Map keyed by one integer. The offset keeps lookups just outside the world
// unique (neighbour tests read one cell past each edge).
const key = (x, y, z) => ((x + 64) * 512 + (y + 64)) * 512 + (z + 64);
const unkey = (k) => [Math.floor(k / 262144) - 64, (Math.floor(k / 512) % 512) - 64, (k % 512) - 64];

// ----------------------------------------------------------------- tree shapes
function setDefault(grid, x, y, z, name) {
  const k = key(x, y, z);
  if (!grid.has(k)) grid.set(k, name);
}

function oak(grid, rnd, x, h, z) {
  const trunk = rnd.randint(4, 6);
  for (let y = h + 1; y < h + 1 + trunk; y++) grid.set(key(x, y, z), "oak_log");
  const top = h + trunk;
  for (let dy = -2; dy < 2; dy++) {
    const r = dy < 0 ? 2 : 1;
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        if (Math.abs(dx) === r && Math.abs(dz) === r && rnd.random() < 0.5) continue;
        setDefault(grid, x + dx, top + dy, z + dz, "oak_leaves");
      }
    }
  }
  setDefault(grid, x, top + 2, z, "oak_leaves");
}

function birch(grid, rnd, x, h, z) {
  const trunk = rnd.randint(6, 8);
  for (let y = h + 1; y < h + 1 + trunk; y++) grid.set(key(x, y, z), "birch_log");
  const top = h + trunk;
  for (let dy = -2; dy < 2; dy++) {
    const r = dy === -2 || dy === -1 ? 2 : 1;
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        if (Math.abs(dx) === r && Math.abs(dz) === r && rnd.random() < 0.5) continue;
        setDefault(grid, x + dx, top + dy, z + dz, "birch_leaves");
      }
    }
  }
  setDefault(grid, x, top + 2, z, "birch_leaves");
}

function spruce(grid, rnd, x, h, z) {
  const top = h + rnd.randint(7, 9);
  for (let y = h + 1; y <= top; y++) grid.set(key(x, y, z), "spruce_log");
  for (let y = h + 2; y < top + 2; y++) {
    const r = Math.min(3, Math.floor((top + 2 - y) / 2));
    for (let dx = -r; dx <= r; dx++) {
      for (let dz = -r; dz <= r; dz++) {
        if (Math.abs(dx) + Math.abs(dz) <= r + 1) setDefault(grid, x + dx, y, z + dz, "spruce_leaves");
      }
    }
  }
}

function pick(rnd, table) {
  const r = rnd.random();
  let acc = 0;
  for (const [kind, p] of table) {
    acc += p;
    if (r < acc) return kind;
  }
  return null;
}

// ----------------------------------------------------------------- generation
export function emptyProps() {
  const o = {};
  for (const k of ["tall_grass", "flower_yellow", "flower_red", "flower_blue", "mushroom_red",
    "mushroom_brown", "boulder", "cactus", "dead_bush", "sugar_cane", "lily_pad",
    "stalactite", "stalagmite", "torch"]) o[k] = [];
  return o;
}

export function generateWorld(cfg = CONFIG) {
  const S = cfg.seed, sx = cfg.sizeX, sy = cfg.sizeY, sz = cfg.sizeZ, sea = cfg.seaLevel, lavaY = cfg.lavaLevel;
  const sd = (k) => S * 1000 + k * 7919;
  const rnd = new PyRandom(S);
  const grid = new Map();

  // heights: domain-warped hills, ridged mountains, thin river channels
  const heights = new Map();
  for (let x = 0; x < sx; x++) {
    for (let z = 0; z < sz; z++) {
      const wx = x + 14.0 * (fbm(x / 40.0, 0.0, z / 40.0, sd(1), 2) - 0.5);
      const wz = z + 14.0 * (fbm(x / 40.0, 3.0, z / 40.0, sd(2), 2) - 0.5);
      const n = fbm(wx / 38.0, 0.0, wz / 38.0, sd(0), 4);
      const mtn = Math.min(1.0, Math.max(0.0, (fbm(wx / 45.0, 40.0, wz / 45.0, sd(3), 2) - 0.5) / 0.12));
      const ridge = 1.0 - Math.abs(2.0 * fbm(wx / 18.0, 70.0, wz / 18.0, sd(4), 3) - 1.0);
      let h = 4.0 + n * 24.0 + mtn * (18.0 + 16.0 * ridge);
      if (Math.abs(fbm(wx / 70.0, 110.0, wz / 70.0, sd(5), 3) - 0.5) < 0.006) h = Math.min(h, sea - 3.0);
      heights.set(x * 1000 + z, Math.max(2, Math.min(sy - 6, Math.trunc(h))));
    }
  }

  for (let x = MONUMENT.x0 - 2; x < MONUMENT.x0 + MONUMENT.width + 2; x++) {
    for (let z = MONUMENT.z0 - 2; z < MONUMENT.z0 + MONUMENT.depth; z++) {
      heights.set(x * 1000 + z, z >= MONUMENT.z0 ? MONUMENT.top : MONUMENT.ring);
    }
  }

  // columns: biome and surface blocks. Steep slopes expose stone, low land becomes beach
  const cols = new Map();
  for (let x = 0; x < sx; x++) {
    for (let z = 0; z < sz; z++) {
      const h = heights.get(x * 1000 + z);
      const nbh = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dz]) => heights.get((x + dx) * 1000 + (z + dz)) ?? h);
      const steep = Math.max(...nbh.map((v) => Math.abs(h - v))) >= 3;
      const t = fbm(x / 55.0, 50.0, z / 55.0, sd(6), 2);
      const m = fbm(x / 55.0, 90.0, z / 55.0, sd(7), 2);
      let biome;
      if (h < sea - 1) biome = "ocean";
      else if (h > 27) biome = "mountain";
      else if (t > 0.56 && m < 0.44) biome = "desert";
      else if (m > 0.52) biome = "forest";
      else biome = "plains";

      let top, sub;
      if (biome === "ocean") { top = h < sea - 4 ? "gravel" : "sand"; sub = "sand"; }
      else if (sea - 1 <= h && h <= sea + 1) { top = "sand"; sub = "sand"; }
      else if (biome === "desert") { top = "sand"; sub = "sandstone"; }
      else if (biome === "mountain") { top = h >= 32 ? "snow" : "stone"; sub = "stone"; }
      else if (steep) { top = "stone"; sub = "stone"; }
      else { top = "grass"; sub = "dirt"; }
      cols.set(x * 1000 + z, [h, biome, top]);

      for (let y = 0; y <= h; y++) {
        let b;
        if (y === 0) b = "bedrock";
        else if (y === h) b = top;
        else if (y >= h - 3) b = sub;
        else b = "stone";
        grid.set(key(x, y, z), b);
      }
    }
  }

  for (const [x, y, z] of monumentCells()) grid.set(key(x, y, z), "marble");

  // ores: one hash per stone voxel, cumulative probability bands
  const ORES = [["coal_ore", 0.035, 40], ["iron_ore", 0.020, 28], ["redstone_ore", 0.008, 16],
    ["lapis_ore", 0.004, 14], ["gold_ore", 0.004, 14], ["diamond_ore", 0.0025, 10],
    ["emerald_ore", 0.0015, 36, "mountain"]];
  for (const [k, b] of Array.from(grid.entries())) {
    if (b !== "stone") continue;
    const [x, y, z] = unkey(k);
    const r = hash(x, y, z, sd(9));
    const biome = cols.get(x * 1000 + z)[1];
    let acc = 0;
    for (const [ore, p, ymax, only] of ORES) {
      if (y > ymax || (only && only !== biome)) continue;
      acc += p;
      if (r < acc) { grid.set(k, ore); break; }
    }
  }

  // caves: 3D noise carve; cave floors at or below lavaLevel fill with lava
  const carved = [];
  for (const [k, b] of Array.from(grid.entries())) {
    const [x, y, z] = unkey(k);
    if (b === "bedrock" || y < 2 || y > cols.get(x * 1000 + z)[0] - 4 || inMonumentArea(x, z)) continue;
    if (fbm(x / 9.0, y / 7.0, z / 9.0, sd(8), 2) > 0.60) {
      if (y <= lavaY) grid.set(k, "lava");
      else { grid.delete(k); carved.push([x, y, z]); }
    }
  }

  const props = emptyProps();
  for (const [x, y, z] of carved) {
    if (grid.has(key(x, y, z))) continue;
    if (STONE_LIKE.has(grid.get(key(x, y + 1, z))) && rnd.random() < 0.04) props.stalactite.push([x, y + 1, z]);
    if (STONE_LIKE.has(grid.get(key(x, y - 1, z))) && rnd.random() < 0.04) props.stalagmite.push([x, y, z]);
  }

  // water fills everything below sea level
  for (const [zk, [h]] of cols) {
    const x = Math.floor(zk / 1000), z = zk % 1000;
    for (let y = h + 1; y <= sea; y++) grid.set(key(x, y, z), "water");
  }

  // trees
  let trees = 0;
  for (const [zk, [h, biome, top]] of cols) {
    const x = Math.floor(zk / 1000), z = zk % 1000;
    if (top !== "grass" || h < sea + 1 || !(x >= 3 && x < sx - 3 && z >= 3 && z < sz - 3)) continue;
    let kind;
    if (biome === "forest") {
      if (rnd.random() > 0.14) continue;
      kind = pick(rnd, [["oak", 0.55], ["birch", 0.30], ["spruce", 0.15]]);
    } else {
      if (rnd.random() > 0.016) continue;
      kind = pick(rnd, [["oak", 0.7], ["birch", 0.3]]);
    }
    ({ oak, birch, spruce })[kind](grid, rnd, x, h, z);
    trees++;
  }

  // surface props
  const GRASS_PLAINS = [["torch", 0.006], ["flower_yellow", 0.030], ["flower_red", 0.020],
    ["flower_blue", 0.012], ["tall_grass", 0.30], ["boulder", 0.003]];
  const GRASS_FOREST = [["mushroom_red", 0.040], ["mushroom_brown", 0.050], ["tall_grass", 0.22],
    ["boulder", 0.004], ["flower_blue", 0.008]];
  const STONE_TOP = [["boulder", 0.012]];
  const DESERT_SAND = [["cactus", 0.018], ["dead_bush", 0.020]];
  for (const [zk, [h, biome, top]] of cols) {
    const x = Math.floor(zk / 1000), z = zk % 1000;
    if (grid.has(key(x, h + 1, z)) || !grid.has(key(x, h, z))) continue;
    const nearWater = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx, dz]) => grid.get(key(x + dx, h, z + dz)) === "water");
    if (top === "sand" && biome !== "desert") {
      if (nearWater && h >= sea && rnd.random() < 0.12) props.sugar_cane.push([x, h + 1, z]);
      continue;
    }
    let table = [];
    if (top === "grass") table = biome === "forest" ? GRASS_FOREST : GRASS_PLAINS;
    else if (top === "stone") table = STONE_TOP;
    else if (top === "sand" && biome === "desert") table = DESERT_SAND;
    const kind = table.length ? pick(rnd, table) : null;
    if (kind) props[kind].push([x, h + 1, z]);
  }
  for (const [zk, [h]] of cols) {
    const x = Math.floor(zk / 1000), z = zk % 1000;
    if (h < sea - 1 && grid.get(key(x, sea, z)) === "water" && !grid.has(key(x, sea + 1, z))) {
      if (rnd.random() < 0.015) props.lily_pad.push([x, sea, z]);
    }
  }

  const biomes = {};
  for (const [, [, biome]] of cols) biomes[biome] = (biomes[biome] || 0) + 1;
  return { grid, cols, props, trees, biomes };
}

// ----------------------------------------------------------------- the world object
export function createWorld(cfg = CONFIG, saved = null) {
  const gen = generateWorld(cfg);
  const world = {
    cfg,
    grid: gen.grid,
    cols: gen.cols,
    props: gen.props,                 // kind -> [[x, y, z], ...] (anchors)
    inventory: {},
    changed: new Map(),       // cell key -> block name or null, every edit so far
    selected: 0,
    player: null,
    stats: { trees: gen.trees, biomes: gen.biomes },
  };
  for (const name of PLACEABLE) world.inventory[name] = 64;
  if (saved && saved.inventory) Object.assign(world.inventory, saved.inventory);
  if (saved && saved.edits) {
    for (const [x, y, z, name] of saved.edits) {
      if (name === null) world.grid.delete(key(x, y, z));
      else world.grid.set(key(x, y, z), name);
      world.changed.set(key(x, y, z), name);
      refreshColumn(world, x, z);
    }
  }
  world.player = { pos: [0, 0, 0], vy: 0, yaw: 0, pitch: 0, onGround: false, walk: 0, swing: 0 };
  if (saved && saved.player) Object.assign(world.player, saved.player);
  else spawnPlayer(world);
  return world;
}

export function spawnPlayer(world) {
  const { sizeX: sx, sizeZ: sz } = world.cfg;
  const cx = Math.trunc(sx / 2), cz = Math.trunc(sz / 2);
  const ordered = Array.from(world.cols.keys()).map((zk) => [Math.floor(zk / 1000), zk % 1000]);
  ordered.sort((a, b) => ((a[0] - cx) ** 2 + (a[1] - cz) ** 2) - ((b[0] - cx) ** 2 + (b[1] - cz) ** 2));
  for (const [x, z] of ordered) {
    const [h, , top] = world.cols.get(x * 1000 + z);
    if (top === "grass" && !world.grid.has(key(x, h + 1, z)) && !world.grid.has(key(x, h + 2, z))) {
      Object.assign(world.player, { pos: [x + 0.5, h + 1, z + 0.5], vy: 0, onGround: true, yaw: 0, pitch: 0, swing: 0 });
      return;
    }
  }
  throw new Error("no grass column with room to stand");
}

export function blockAt(world, x, y, z) {
  return world.grid.get(key(x, y, z));
}

export function inBounds(world, x, y, z) {
  const c = world.cfg;
  return x >= 0 && x < c.sizeX && y >= 0 && y < c.sizeY && z >= 0 && z < c.sizeZ;
}

function refreshColumn(world, x, z) {
  const c = world.cfg;
  const biome = world.cols.get(x * 1000 + z)?.[1] ?? "plains";
  for (let y = c.sizeY - 1; y >= 0; y--) {
    const b = world.grid.get(key(x, y, z));
    if (b !== undefined && !LIQUID.has(b)) {
      world.cols.set(x * 1000 + z, [y, biome, b]);
      return;
    }
  }
  world.cols.set(x * 1000 + z, [0, biome, null]);
}

// Chunks that must be re-meshed after a change at (x, y, z): its own and any it borders.
export function dirtyChunks(world, x, y, z) {
  const cs = world.cfg.chunk;
  const out = new Set([`${Math.floor(x / cs)},${Math.floor(z / cs)}`]);
  for (const [dx, dy, dz] of D6) {
    const nx = x + dx, ny = y + dy, nz = z + dz;
    if (inBounds(world, nx, ny, nz)) out.add(`${Math.floor(nx / cs)},${Math.floor(nz / cs)}`);
  }
  return out;
}

// Props stand on a block (stalactites hang from one). A prop goes when its support goes, or
// when a block is placed into its cell. Returns the anchors removed.
function dropOrphanProps(world, x, y, z) {
  const removed = [];
  for (const a of [[x, y, z], [x, y + 1, z], [x, y - 1, z]]) {
    const kind = propKindAt(world, a);
    if (!kind) continue;
    const support = kind === "stalactite" ? a : [a[0], a[1] - 1, a[2]];
    const occupied = a[0] === x && a[1] === y && a[2] === z && world.grid.has(key(x, y, z)) && kind !== "lily_pad" && kind !== "stalactite";
    if (occupied || !world.grid.has(key(...support))) {
      world.props[kind] = world.props[kind].filter(([px, py, pz]) => !(px === a[0] && py === a[1] && pz === a[2]));
      removed.push(a);
    }
  }
  return removed;
}

function propKindAt(world, a) {
  for (const [kind, list] of Object.entries(world.props)) {
    if (list.some(([px, py, pz]) => px === a[0] && py === a[1] && pz === a[2])) return kind;
  }
  return null;
}

// Set a cell (name null = air). Returns { chunks, removedProps } for the renderer.
export function setBlock(world, x, y, z, name) {
  if (!inBounds(world, x, y, z)) return null;
  if (name === null) world.grid.delete(key(x, y, z));
  else world.grid.set(key(x, y, z), name);
  world.changed.set(key(x, y, z), name);
  refreshColumn(world, x, z);
  const removedProps = dropOrphanProps(world, x, y, z);
  return { chunks: dirtyChunks(world, x, y, z), removedProps };
}

export function breakBlock(world, x, y, z) {
  const b = world.grid.get(key(x, y, z));
  if (b === undefined || LIQUID.has(b) || b === "bedrock") return null;
  const change = setBlock(world, x, y, z, null);
  const drop = b in DROPS ? DROPS[b] : b;
  if (drop) world.inventory[drop] = (world.inventory[drop] || 0) + 1;
  world.player.swing = PLAYER_CONST.swingTime;
  return { block: b, ...change };
}

export function placeBlock(world, x, y, z, name) {
  if (!inBounds(world, x, y, z) || (world.inventory[name] || 0) <= 0) return null;
  if (playerOverlaps(world, x, y, z)) return null;          // no blocks inside the player
  const cur = world.grid.get(key(x, y, z));
  if (cur !== undefined && !LIQUID.has(cur)) return null;
  const change = setBlock(world, x, y, z, name);
  world.inventory[name] -= 1;
  world.player.swing = PLAYER_CONST.swingTime;
  return { block: name, ...change };
}

// Amanatides-Woo voxel walk. Origin and direction are Minecraft coordinates; direction is unit length.
// Returns { cell: [x,y,z], normal: [nx,ny,nz], t } for the first solid block, or null.
export function raycast(world, origin, dir, maxDist = PLAYER_CONST.reach) {
  const [ox, oy, oz] = origin, [dx, dy, dz] = dir;
  let ix = Math.floor(ox), iy = Math.floor(oy), iz = Math.floor(oz);
  const solid = (x, y, z) => {
    const b = world.grid.get(key(x, y, z));
    return b !== undefined && !LIQUID.has(b);
  };
  if (solid(ix, iy, iz)) return { cell: [ix, iy, iz], normal: [0, 0, 0], t: 0 };
  const sx = dx > 0 ? 1 : -1, sy = dy > 0 ? 1 : -1, sz = dz > 0 ? 1 : -1;
  const tdx = dx ? Math.abs(1 / dx) : Infinity, tdy = dy ? Math.abs(1 / dy) : Infinity, tdz = dz ? Math.abs(1 / dz) : Infinity;
  let tmx = dx ? (ix + (dx > 0 ? 1 : 0) - ox) / dx : Infinity;
  let tmy = dy ? (iy + (dy > 0 ? 1 : 0) - oy) / dy : Infinity;
  let tmz = dz ? (iz + (dz > 0 ? 1 : 0) - oz) / dz : Infinity;
  let t = 0, normal = [0, 0, 0];
  while (t <= maxDist) {
    if (tmx < tmy && tmx < tmz) { t = tmx; tmx += tdx; ix += sx; normal = [-sx, 0, 0]; }
    else if (tmy < tmz) { t = tmy; tmy += tdy; iy += sy; normal = [0, -sy, 0]; }
    else { t = tmz; tmz += tdz; iz += sz; normal = [0, 0, -sz]; }
    if (t > maxDist) break;
    if (solid(ix, iy, iz)) return { cell: [ix, iy, iz], normal, t };
  }
  return null;
}

// ----------------------------------------------------------------- player physics (same as character.py)
const P = PLAYER_CONST;

function collides(world, px, py, pz) {
  const lo = Math.floor(py), hi = Math.floor(py + P.height - 0.01);
  for (const ox of [-P.halfWidth, P.halfWidth]) {
    for (const oz of [-P.halfWidth, P.halfWidth]) {
      const cx = Math.floor(px + ox), cz = Math.floor(pz + oz);
      for (let cy = lo; cy <= hi; cy++) {
        const b = world.grid.get(key(cx, cy, cz));
        if (b !== undefined && !LIQUID.has(b)) return true;
      }
    }
  }
  return false;
}

function feetBlocked(world, px, y, pz) {
  const cy = Math.floor(y);
  for (const ox of [-P.halfWidth, P.halfWidth]) {
    for (const oz of [-P.halfWidth, P.halfWidth]) {
      const b = world.grid.get(key(Math.floor(px + ox), cy, Math.floor(pz + oz)));
      if (b !== undefined && !LIQUID.has(b)) return true;
    }
  }
  return false;
}

export function playerUpdate(world, dt, { fwd = 0, strafe = 0, jump = false, sprint = false } = {}) {
  const p = world.player;
  dt = Math.min(dt, 0.05);
  const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw);
  const rx = -Math.cos(p.yaw), rz = Math.sin(p.yaw);   // right = forward x up in this right-handed frame
  const speed = sprint ? P.sprint : P.walk;
  let dx = fx * fwd + rx * strafe, dz = fz * fwd + rz * strafe;
  const n = Math.hypot(dx, dz);
  if (n > 1e-6) { dx = (dx / n) * speed * dt; dz = (dz / n) * speed * dt; } else { dx = 0; dz = 0; }
  if (jump && p.onGround) p.vy = P.jumpV;

  // horizontal, one axis at a time, with a one-block step up
  let [px, py, pz] = p.pos;
  for (const [axis, delta] of [[0, dx], [2, dz]]) {
    if (delta === 0) continue;
    const nx = axis === 0 ? px + delta : px;
    const nz = axis === 2 ? pz + delta : pz;
    if (!collides(world, nx, py, nz)) { px = nx; pz = nz; }
    else if (p.onGround && !collides(world, nx, py + 1.0, nz)) { px = nx; py = py + 1.0; pz = nz; }
  }

  // vertical
  p.vy -= P.gravity * dt;
  let ny = py + p.vy * dt;
  if (p.vy > 0) {
    if (collides(world, px, ny, pz)) { p.vy = 0; ny = py; }
    p.onGround = false;
  } else if (feetBlocked(world, px, ny, pz)) {
    ny = Math.floor(ny) + 1.0;
    p.vy = 0;
    p.onGround = true;
  } else {
    p.onGround = false;
  }
  p.pos = [px, ny, pz];
  if (n > 1e-6 && p.onGround) p.walk += speed * dt * 2.4;
  p.swing = Math.max(0, p.swing - dt);
  if (p.pos[1] < -20) spawnPlayer(world);
}

export function look(world, dyaw, dpitch) {
  const p = world.player;
  p.yaw = (p.yaw + dyaw) % (2 * Math.PI);
  p.pitch = Math.max(-1.45, Math.min(1.45, p.pitch + dpitch));
}

export function eyePos(world) {
  const [x, y, z] = world.player.pos;
  return [x, y + P.eye, z];
}

export function lookDir(world) {
  const { yaw, pitch } = world.player;
  return [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
}

export function target(world) {
  return raycast(world, eyePos(world), lookDir(world), P.reach);
}

function playerOverlaps(world, x, y, z) {
  const [px, py, pz] = world.player.pos;
  return x + 1 > px - P.halfWidth && x < px + P.halfWidth &&
    y + 1 > py && y < py + P.height &&
    z + 1 > pz - P.halfWidth && z < pz + P.halfWidth;
}

export function actBreak(world) {
  const hit = target(world);
  if (!hit) return null;
  const [x, y, z] = hit.cell;
  return breakBlock(world, x, y, z);
}

export function actPlace(world) {
  const hit = target(world);
  if (!hit || (hit.normal[0] === 0 && hit.normal[1] === 0 && hit.normal[2] === 0)) return null;
  const [x, y, z] = [hit.cell[0] + hit.normal[0], hit.cell[1] + hit.normal[1], hit.cell[2] + hit.normal[2]];
  return placeBlock(world, x, y, z, HOTBAR[world.selected]);
}

export function selectSlot(world, i) {
  world.selected = Math.max(0, Math.min(HOTBAR.length - 1, i));
  return HOTBAR[world.selected];
}

// Snapshot of what the player changed, for saving in the browser.
export function saveState(world) {
  const edits = [];
  for (const [k, name] of world.changed) edits.push([...unkey(k), name]);
  const p = world.player;
  return { version: 1, seed: world.cfg.seed, edits, inventory: world.inventory,
    player: { pos: p.pos, vy: 0, yaw: p.yaw, pitch: p.pitch, onGround: p.onGround } };
}

