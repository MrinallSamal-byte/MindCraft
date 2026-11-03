// Texture atlas drawn at runtime on a canvas: 16x16 pixel-art tiles for every block and prop.
// No image files, so the site is just code. Tile names are used by the renderer.

const TILE = 16;
const PER_ROW = 16;

// sRGB colours in 0..1. speck = a second colour scattered over the tile (ore, bark, leaf tips).
const TILES = {
  bedrock: { base: [0.14, 0.14, 0.14], speck: [0.05, 0.05, 0.05], density: 0.3 },
  stone: { base: [0.46, 0.46, 0.47], speck: [0.66, 0.65, 0.63], density: 0.16 },
  dirt: { base: [0.45, 0.30, 0.18], speck: [0.32, 0.20, 0.11], density: 0.25 },
  grass_top: { base: [0.38, 0.68, 0.22], speck: [0.52, 0.80, 0.32], density: 0.3 },
  grass_side: { base: [0.45, 0.30, 0.18], speck: [0.32, 0.20, 0.11], density: 0.25, band: [0.38, 0.68, 0.22] },
  sand: { base: [0.88, 0.82, 0.60], speck: [0.96, 0.92, 0.74], density: 0.2 },
  sandstone: { base: [0.82, 0.74, 0.54], speck: [0.62, 0.53, 0.32], density: 0.2 },
  gravel: { base: [0.52, 0.50, 0.48], speck: [0.72, 0.70, 0.67], density: 0.35 },
  snow: { base: [0.96, 0.97, 1.0], speck: [0.82, 0.86, 0.95], density: 0.1 },
  marble: { base: [0.90, 0.90, 0.88], speck: [0.78, 0.78, 0.76], density: 0.12 },
  log_top: { base: [0.62, 0.50, 0.32], ring: true },
  oak_bark: { base: [0.40, 0.29, 0.16], stripes: true },
  birch_bark: { base: [0.92, 0.91, 0.86], speck: [0.22, 0.21, 0.20], density: 0.18 },
  spruce_bark: { base: [0.32, 0.22, 0.13], stripes: true },
  oak_leaves: { base: [0.26, 0.56, 0.16], speck: [0.36, 0.70, 0.22], density: 0.3, holes: true },
  birch_leaves: { base: [0.46, 0.66, 0.22], speck: [0.60, 0.78, 0.34], density: 0.3, holes: true },
  spruce_leaves: { base: [0.13, 0.31, 0.16], speck: [0.20, 0.42, 0.24], density: 0.3, holes: true },
  lava: { base: [0.85, 0.28, 0.04], speck: [1.0, 0.86, 0.34], density: 0.4 },
  tallgrass: { base: [0.36, 0.62, 0.20], shape: "blades" },
  flower_yellow: { base: [0.95, 0.82, 0.12], shape: "flower" },
  flower_red: { base: [0.85, 0.12, 0.10], shape: "flower" },
  flower_blue: { base: [0.22, 0.42, 0.90], shape: "flower" },
  mushroom_red: { base: [0.80, 0.10, 0.08], shape: "mushroom" },
  mushroom_brown: { base: [0.60, 0.42, 0.26], shape: "mushroom" },
  deadbush: { base: [0.50, 0.36, 0.18], shape: "twigs" },
  cane: { base: [0.52, 0.80, 0.42], stripes: true },
  lily: { base: [0.20, 0.55, 0.22], shape: "pad" },
  cactus: { base: [0.20, 0.50, 0.18], speck: [0.08, 0.26, 0.08], density: 0.25 },
  torch_wood: { base: [0.42, 0.28, 0.14], stripes: true },
  torch_flame: { base: [1.0, 0.78, 0.25], speck: [1.0, 0.95, 0.6], density: 0.4 },
  hammer: { base: [0.65, 0.68, 0.72], shape: "hammer" },
};
// Ores: grey stone with a coloured speckle.
const ORE_COLOURS = {
  coal_ore: [0.10, 0.10, 0.10], iron_ore: [0.85, 0.60, 0.45], gold_ore: [1.0, 0.84, 0.20],
  lapis_ore: [0.15, 0.30, 0.90], redstone_ore: [0.95, 0.10, 0.10], diamond_ore: [0.40, 0.95, 0.95],
  emerald_ore: [0.20, 0.90, 0.40],
};
for (const name of Object.keys(ORE_COLOURS)) {
  TILES[name] = { base: [0.46, 0.46, 0.47], speck: ORE_COLOURS[name], density: 0.12 };
}

// integer hash to [0, 1), for pixel noise
function noise(x, y, s) {
  let n = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 2246822519)) >>> 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function paint(def, seed) {
  const px = new Uint8ClampedArray(TILE * TILE * 4);
  const set = (x, y, rgb, a = 255) => {
    const i = (y * TILE + x) * 4;
    px[i] = rgb[0] * 255; px[i + 1] = rgb[1] * 255; px[i + 2] = rgb[2] * 255; px[i + 3] = a;
  };
  const shade = (rgb, v) => rgb.map((c) => Math.min(1, c * v));
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      const v = 0.84 + 0.26 * noise(x, y, seed);
      let rgb = def.base;
      if (def.stripes) rgb = shade(def.base, 0.82 + 0.18 * Math.sin(x * 1.7 + noise(0, y, seed) * 3));
      if (def.ring) {
        const d = Math.hypot(x - 7.5, y - 7.5);
        rgb = shade(def.base, 0.8 + 0.2 * Math.sin(d * 1.6));
      }
      if (def.speck && noise(x + 91, y + 17, seed) < def.density) rgb = def.speck;
      if (def.band && y < 4) rgb = def.band;               // grass top band on the side
      let alpha = 255;
      if (def.holes && noise(x + 3, y + 5, seed + 7) < 0.22) alpha = 0;
      set(x, y, shade(rgb, v), alpha);
    }
  }
  if (def.shape) drawShape(def, set);
  return px;
}

// Alpha shapes for props, drawn as cross-planes or flat pads in the renderer.
function drawShape(def, set) {
  const shapes = {
    blades: (x, y) => {
      for (const [cx, w] of [[4, 1], [8, 1], [12, 1]]) {
        if (Math.abs(x - cx - (15 - y) * 0.15) < w && y > 2) return true;
      }
      return false;
    },
    flower: (x, y) => (y > 6 && x === 8) || (Math.hypot(x - 8, y - 5) < 2.6),
    mushroom: (x, y) => (y > 9 && Math.abs(x - 8) < 2) || (y <= 9 && y > 4 && Math.abs(x - 8) <= 4),
    twigs: (x, y) => (Math.abs(x - y) < 1.2 && y < 14) || (Math.abs(x - (15 - y)) < 1.2 && y < 14),
    pad: (x, y) => Math.hypot(x - 8, y - 8) < 7.2,
    hammer: () => true,
  };
  const inside = shapes[def.shape];
  if (!inside) return;
  for (let y = 0; y < TILE; y++) {
    for (let x = 0; x < TILE; x++) {
      if (def.shape === "hammer") {
        const onHandle = Math.abs((15 - y) - x) <= 1 && y >= 5 && y <= 14;
        const onHead = x >= 2 && x <= 9 && y >= 2 && y <= 7;
        if (onHead) set(x, y, [0.72, 0.74, 0.78], 255);
        else if (onHandle) set(x, y, [0.48, 0.32, 0.16], 255);
        else set(x, y, [0, 0, 0], 0);
      } else if (!inside(x, y)) {
        set(x, y, [0, 0, 0], 0);
      }
    }
  }
}

// Returns { canvas, tiles: name -> { col, row } }. Tile names not in TILES fall back to stone.
export function buildAtlas(doc = globalThis.document) {
  const names = Object.keys(TILES);
  const canvas = doc.createElement("canvas");
  canvas.width = canvas.height = TILE * PER_ROW;
  const ctx = canvas.getContext("2d");
  const tiles = {};
  names.forEach((name, i) => {
    const col = i % PER_ROW, row = Math.floor(i / PER_ROW);
    const img = new ImageData(paint(TILES[name], 101 + i * 7), TILE, TILE);
    ctx.putImageData(img, col * TILE, row * TILE);
    tiles[name] = { col, row };
  });
  return { canvas, tiles, size: TILE * PER_ROW, tileSize: TILE };
}

// Which tile a block face shows. dir is [dx, dy, dz] in Minecraft coordinates.
export function faceTile(block, dir) {
  if (block === "grass") return dir[1] === 1 ? "grass_top" : dir[1] === -1 ? "dirt" : "grass_side";
  if (block === "oak_log") return dir[1] !== 0 ? "log_top" : "oak_bark";
  if (block === "birch_log") return dir[1] !== 0 ? "log_top" : "birch_bark";
  if (block === "spruce_log") return dir[1] !== 0 ? "log_top" : "spruce_bark";
  return block in TILES ? block : "stone";
}

export const PROP_TILE = {
  tall_grass: "tallgrass", flower_yellow: "flower_yellow", flower_red: "flower_red",
  flower_blue: "flower_blue", mushroom_red: "mushroom_red", mushroom_brown: "mushroom_brown",
  dead_bush: "deadbush", sugar_cane: "cane", lily_pad: "lily", cactus: "cactus",
  torch_stick: "torch_wood", torch_flame: "torch_flame", boulder: "stone",
  stalactite: "stone", stalagmite: "stone",
};
