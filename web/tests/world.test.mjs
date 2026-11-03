// Run with: npm test   (from the web/ folder, Node 18 or newer)
// Reference numbers were printed by Python (blender/mc/core.py) and by the Blender build.

import { test } from "node:test";
import assert from "node:assert/strict";
import { PyRandom } from "../js/random.js";
import {
  CONFIG, noise, generateWorld, createWorld, blockAt, setBlock, breakBlock, placeBlock,
  playerUpdate, updateFalling, actBreak, actPlace, selectSlot, target, saveState, dirtyChunks, monumentCells,
  inWater, isMonumentCell, HARD_BLOCKS,
} from "../js/world.js";

const sd = (k) => CONFIG.seed * 1000 + k * 7919;   // the seed of noise field k in core.py

test("random numbers match Python's random module", () => {
  const r = new PyRandom(1337);
  const expect = [0.6177528569514706, 0.5332655736050008, 0.36584835924937553, 0.5857873539022715,
    0.16568728368878083, 0.8243737469076314, 0.38370480861420864, 0.7896128249156874];
  assert.deepEqual(Array.from({ length: 8 }, () => r.random()), expect);
  const a = new PyRandom(1337);
  assert.deepEqual(Array.from({ length: 12 }, () => a.randint(4, 6)), [6, 6, 6, 5, 6, 6, 6, 4, 5, 5, 6, 5]);
  const b = new PyRandom(1337);
  assert.deepEqual(Array.from({ length: 12 }, () => b.randint(0, 9)), [9, 8, 5, 9, 9, 2, 5, 6, 5, 4, 6, 3]);
});

test("noise matches core.py", () => {
  const base = sd(0);
  assert.equal(noise.hash(0, 0, 0, base), 0.5994918615556071);
  assert.equal(noise.hash(1, 2, 3, base), 0.6332693120076482);
  assert.equal(noise.hash(-5, 7, -11, base), 0.1634777898815176);
  assert.equal(noise.hash(40, 10, 70, base), 0.8363836267582103);
  assert.equal(noise.fbm(0.3, 0.0, 1.7, sd(1), 2), 0.4938686814788486);
  assert.equal(noise.fbm(12.5, 3.0, -4.25, sd(1), 2), 0.44605522648834284);
  assert.equal(noise.fbm(50.0, 50.0, 50.0, sd(1), 2), 0.9208544074218227);
});

test("generated world matches the Blender build (same seed)", () => {
  const w = generateWorld(CONFIG);
  assert.equal(w.grid.size, 196189);
  assert.equal(w.trees, 62);
  assert.deepEqual(w.biomes, { ocean: 1295, plains: 2817, mountain: 2011, forest: 1005, desert: 2088 });
  const counts = Object.fromEntries(Object.entries(w.props).filter(([, v]) => v.length).map(([k, v]) => [k, v.length]));
  assert.deepEqual(counts, {
    tall_grass: 468, flower_yellow: 49, flower_red: 19, flower_blue: 14, mushroom_red: 13,
    mushroom_brown: 13, boulder: 11, cactus: 34, dead_bush: 48, sugar_cane: 21, lily_pad: 23,
    stalactite: 151, stalagmite: 147, torch: 13,
  });
});

test("the monument's name is carved in marble on the cliff face, with air in front", () => {
  const w = createWorld();
  const cells = monumentCells();
  assert.equal(cells.length, 288, "letter cells");
  for (const [x, y, z] of cells) {
    assert.equal(blockAt(w, x, y, z), "marble", `letter at ${x},${y},${z}`);
    assert.equal(blockAt(w, x, y, z - 1), undefined, `air in front of ${x},${y},${z}`);
  }
});

test("the lettering reads left to right for a player at spawn looking north", () => {
  // Facing +z, the player's right hand is -x (see playerUpdate), so left to right on screen is
  // decreasing x. The top row of the first line must then spell out the glyphs in reading order.
  const top = monumentCells().filter(([, y]) => y === 34);
  const xs = top.map(([x]) => x);
  let row = "";
  for (let x = Math.max(...xs); x >= Math.min(...xs); x--) row += top.some(([cx]) => cx === x) ? "#" : ".";
  assert.equal(row, "#...#.####...###..#...#..###..#.....#..........####..###..#...#..###..#");
});

test("the player spawns on grass in the middle of the world", () => {
  const w = createWorld();
  assert.deepEqual(w.player.pos, [34.5, 19, 36.5]);
  assert.equal(blockAt(w, 34, 18, 36), "grass");
});

function lookDown(world, pitch) {
  world.player.yaw = 0;
  world.player.pitch = pitch;
}

test("breaking a block gives its drop and exposes the block below", () => {
  const w = createWorld();
  lookDown(w, -0.45);
  const hit = target(w);
  const [x, y, z] = hit.cell;
  const before = blockAt(w, x, y, z);
  const drop = before === "grass" ? "dirt" : before;
  const got = w.inventory[drop];
  const res = actBreak(w);
  assert.equal(res.block, before);
  assert.equal(blockAt(w, x, y, z), undefined);
  assert.equal(w.inventory[drop], got + 1);
  assert.ok(res.chunks.has([...dirtyChunks(w, x, y, z)][0]), "its own chunk is rebuilt");
  assert.ok(blockAt(w, x, y - 1, z) !== undefined, "the block below is still there");
});

test("placing uses the selected block and refuses occupied cells and the player's own cell", () => {
  const w = createWorld();
  lookDown(w, -0.45);
  assert.ok(actBreak(w), "dig a hole first");
  selectSlot(w, 0);                                          // stone
  const stone = w.inventory.stone;
  const placed = actPlace(w);
  assert.ok(placed, "placed a block");
  assert.equal(placed.block, "stone");
  assert.equal(w.inventory.stone, stone - 1);
  assert.equal(placeBlock(w, 34, 19, 36, "dirt"), null, "cannot place into the player");
  let solid = null;
  for (let x = 0; x < 96 && !solid; x++) {
    for (let y = 0; y < 48 && !solid; y++) {
      for (let z = 0; z < 96 && !solid; z++) if (blockAt(w, x, y, z) === "stone") solid = [x, y, z];
    }
  }
  assert.equal(placeBlock(w, ...solid, "dirt"), null, "cannot place into a solid block");
});

test("breaking the support removes the flower that stands on it", () => {
  const w = createWorld();
  const [x, y, z] = w.props.flower_yellow[0];
  const res = setBlock(w, x, y - 1, z, null);
  assert.ok(res.removedProps.some(([a, b, c]) => a === x && b === y && c === z));
  assert.ok(!w.props.flower_yellow.some(([a, b, c]) => a === x && b === y && c === z));
});

test("gravity lands the player on the ground", () => {
  const w = createWorld();
  const [px, py, pz] = w.player.pos;
  w.player.pos = [px, py + 6, pz];
  w.player.onGround = false;
  for (let i = 0; i < 180; i++) playerUpdate(w, 1 / 60);
  assert.equal(w.player.onGround, true);
  assert.equal(w.player.pos[1], py);
});

test("a jump rises about 1.1 m and comes back down", () => {
  const w = createWorld();
  const start = w.player.pos[1];
  playerUpdate(w, 1 / 60, { jump: true });
  let peak = start;
  for (let i = 0; i < 90; i++) {
    playerUpdate(w, 1 / 60);
    peak = Math.max(peak, w.player.pos[1]);
  }
  assert.ok(peak - start > 0.9 && peak - start < 1.3, `peak +${(peak - start).toFixed(2)}`);
  assert.equal(w.player.onGround, true);
});

test("a two-block wall stops the player", () => {
  const w = createWorld();
  const [px, py, pz] = w.player.pos;
  const cx = Math.floor(px), cz = Math.floor(pz), by = Math.floor(py);
  setBlock(w, cx, by, cz + 2, "stone");
  setBlock(w, cx, by + 1, cz + 2, "stone");
  w.player.pos = [cx + 0.5, by, cz + 0.5];
  w.player.yaw = 0;
  for (let i = 0; i < 180; i++) playerUpdate(w, 1 / 60, { fwd: 1 });
  assert.ok(w.player.pos[2] + 0.3 <= cz + 2 + 1e-9, `z=${w.player.pos[2]}`);
});

test("edits and inventory survive a save and reload", () => {
  const w = createWorld();
  lookDown(w, -0.45);
  const [x, y, z] = target(w).cell;
  breakBlock(w, x, y, z);
  const saved = JSON.parse(JSON.stringify(saveState(w)));
  const again = createWorld(CONFIG, saved);
  assert.equal(blockAt(again, x, y, z), undefined, "the broken block stays broken");
  assert.deepEqual(again.inventory, w.inventory);
  assert.deepEqual(again.player.pos, w.player.pos);
});

test("the hotbar keeps a valid selection", () => {
  const w = createWorld();
  assert.equal(selectSlot(w, 99), "snow");
  assert.equal(selectSlot(w, -4), "stone");
});

// First cell (scanning x, then y, then z) whose block and position satisfy the test.
function findCell(w, test) {
  for (let x = 0; x < CONFIG.sizeX; x++) {
    for (let y = 0; y < CONFIG.sizeY; y++) {
      for (let z = 0; z < CONFIG.sizeZ; z++) if (test(blockAt(w, x, y, z) ?? "", x, y, z)) return [x, y, z];
    }
  }
  return null;
}

// A trunk log standing directly on the ground.
const trunkBase = (w) => findCell(w, (b, x, y, z) =>
  /_log$/.test(b) && ["grass", "dirt"].includes(blockAt(w, x, y - 1, z)));

const treeBlockCount = (w) => [...w.grid.values()].filter((b) => /_(log|leaves)$/.test(b)).length;
const logCount = (w) => [...w.grid.values()].filter((b) => /_log$/.test(b)).length;

// Runs the falling groups until they have all landed.
function settle(w) {
  for (let i = 0; i < 3000 && w.falling.length; i++) updateFalling(w, 1 / 60);
}

test("cutting a trunk brings the tree above it down, and every log lands", () => {
  const w = createWorld();
  const [x, y, z] = trunkBase(w);
  const logs = logCount(w), trees = treeBlockCount(w);
  breakBlock(w, x, y, z);
  assert.ok(w.falling.length >= 1, "the part above comes loose");
  assert.equal(blockAt(w, x, y + 1, z), undefined, "that part has left its place");
  settle(w);
  assert.equal(w.falling.length, 0, "it lands");
  assert.equal(logCount(w), logs - 1, "every log is still there, except the one cut");
  assert.ok(treeBlockCount(w) < trees, "leaves may be crushed under a landing trunk, never added");
});

test("a trunk with room topples and lies flat on the ground", () => {
  const w = createWorld();
  for (let tries = 0; tries < 30; tries++) {
    const [x, y, z] = trunkBase(w);
    let above = 0;
    while (/_log$/.test(blockAt(w, x, y + 1 + above, z) ?? "")) above++;
    breakBlock(w, x, y, z);
    const toppled = w.falling.some((f) => f.plan);
    settle(w);
    if (!toppled) continue;
    // The logs that were above the cut now lie along the ground, next to the stump.
    let lying = 0;
    for (let dx = -9; dx <= 9; dx++) {
      for (let dz = -9; dz <= 9; dz++) {
        for (let dy = -1; dy <= 1; dy++) if (/_log$/.test(blockAt(w, x + dx, y + dy, z + dz) ?? "")) lying++;
      }
    }
    assert.ok(lying >= above, `${lying} logs lie near the stump, expected at least ${above}`);
    return;
  }
  assert.fail("no trunk toppled");
});

test("a tree still in the air is saved where it will land", () => {
  const w = createWorld();
  const [x, y, z] = trunkBase(w);
  const logs = logCount(w);
  breakBlock(w, x, y, z);
  for (let i = 0; i < 5; i++) updateFalling(w, 1 / 60);
  assert.ok(w.falling.length >= 1, "still falling");
  const saved = JSON.parse(JSON.stringify(saveState(w)));
  const again = createWorld(CONFIG, saved);
  assert.equal(logCount(again), logs - 1, "no log is lost on reload");
});

test("breaking a leaf does not drop anything", () => {
  const w = createWorld();
  const [x, y, z] = findCell(w, (b) => b.endsWith("_leaves"));
  const before = treeBlockCount(w);
  breakBlock(w, x, y, z);
  assert.equal(w.falling.length, 0);
  assert.equal(treeBlockCount(w), before - 1);
});

test("hard blocks require a hammer and cannot be broken with soft items", () => {
  const w = createWorld();
  const stoneCell = findCell(w, (b) => b === "stone");
  assert.ok(stoneCell, "found stone cell");
  const [sx, sy, sz] = stoneCell;
  // Attempt with dirt: should be refused
  const refused = breakBlock(w, sx, sy, sz, "dirt");
  assert.deepEqual(refused, { refused: "tool_required", block: "stone", required: "hammer" });
  assert.equal(blockAt(w, sx, sy, sz), "stone");
  // Attempt with bare hands (null): should ALSO be refused
  const refusedBare = breakBlock(w, sx, sy, sz, null);
  assert.deepEqual(refusedBare, { refused: "tool_required", block: "stone", required: "hammer" });
  assert.equal(blockAt(w, sx, sy, sz), "stone");
  // Attempt with hammer: should succeed
  const allowed = breakBlock(w, sx, sy, sz, "hammer");
  assert.ok(allowed && allowed.block === "stone");
  assert.equal(blockAt(w, sx, sy, sz), undefined);
});

test("swimming player can step up onto shore blocks", () => {
  const w = createWorld();
  // Set up an obstacle at water level
  w.player.pos = [10.6, 16.0, 10.5];
  // Put player in water at (10, 16, 10)
  setBlock(w, 10, 16, 10, "water");
  // Put a shore block at (11, 16, 10)
  setBlock(w, 11, 16, 10, "sand");
  setBlock(w, 11, 17, 10, null); // air above shore
  w.player.yaw = Math.PI / 2; // looking east (+x)
  w.player.onGround = false;
  for (let i = 0; i < 15; i++) playerUpdate(w, 0.05, { fwd: 1 });
  // Player should step up onto y=17 (top of shore)
  assert.ok(w.player.pos[1] >= 17.0, `stepped up onto shore, y=${w.player.pos[1]}`);
});

test("breaking a block adjacent to water below sea level triggers water flow", () => {
  const w = createWorld();
  // Find a solid block at sea level adjacent to water
  let targetBlock = null;
  for (let x = 1; x < CONFIG.sizeX - 1 && !targetBlock; x++) {
    for (let z = 1; z < CONFIG.sizeZ - 1 && !targetBlock; z++) {
      for (let y = 1; y <= CONFIG.seaLevel && !targetBlock; y++) {
        const b = blockAt(w, x, y, z);
        if (b && b !== "water" && b !== "bedrock") {
          const hasWater = [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]]
            .some(([dx,dy,dz]) => blockAt(w, x+dx, y+dy, z+dz) === "water");
          if (hasWater) targetBlock = [x, y, z];
        }
      }
    }
  }
  assert.ok(targetBlock, "found coastal block next to water");
  const [bx, by, bz] = targetBlock;
  breakBlock(w, bx, by, bz, "hammer");
  assert.equal(blockAt(w, bx, by, bz), "water", "water flows into the opened space");
});

test("player in water has buoyancy and swimming capability", () => {
  const w = createWorld();
  // Find a generated water cell (e.g. ocean column at y = 14)
  let waterCell = null;
  for (let x = 2; x < CONFIG.sizeX - 2 && !waterCell; x++) {
    for (let z = 2; z < CONFIG.sizeZ - 2 && !waterCell; z++) {
      if (blockAt(w, x, 14, z) === "water") waterCell = [x, 14, z];
    }
  }
  assert.ok(waterCell, "found water cell");
  const [wx, wy, wz] = waterCell;
  w.player.pos = [wx + 0.5, wy, wz + 0.5];
  assert.ok(inWater(w, wx + 0.5, wy, wz + 0.5), "player is in water");
  w.player.vy = 0;
  // Simulate falling in water: downward velocity should be softly capped, not -32 dt
  playerUpdate(w, 1 / 60);
  assert.ok(w.player.vy >= -2.5, "buoyancy softens downward velocity");
  // Simulate swim upward
  playerUpdate(w, 1 / 60, { jump: true });
  assert.ok(w.player.vy > 3.0, "swimming up imparts positive velocity");
});

test("world boundary stops player from walking off into the void", () => {
  const w = createWorld();
  w.player.pos = [1.2, 20, 10.5];
  w.player.yaw = -Math.PI / 2; // looking west (-x)
  for (let i = 0; i < 60; i++) playerUpdate(w, 1 / 60, { fwd: 1 });
  assert.ok(w.player.pos[0] >= 1.0, "cannot cross boundary into void");
});

test("monument letters are protected from accidental breaking", () => {
  const w = createWorld();
  const cells = monumentCells();
  const [mx, my, mz] = cells[0];
  assert.ok(isMonumentCell(mx, my, mz));
  const res = breakBlock(w, mx, my, mz, "hammer");
  assert.deepEqual(res, { refused: "monument", block: "marble" });
  assert.equal(blockAt(w, mx, my, mz), "marble", "monument block was not broken");
});

