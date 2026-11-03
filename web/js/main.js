// Browser entry point: input, pointer lock, HUD, the game loop and saving to this browser.
// Everything game-related lives in world.js and render.js; this file wires them to the page.

import * as THREE from "three";
import { buildAtlas } from "./atlas.js";
import { WorldRenderer } from "./render.js";
import {
  CONFIG, HOTBAR, PLACEABLE, HARD_BLOCKS, blockAt, createWorld, playerUpdate, updateFalling, look, actBreak, actPlace,
  selectSlot, saveState, target, placeBlock, inWater,
} from "./world.js";
import {
  playPlace, playBreak, playStep, playJump, playSplash, toggleMute, isMuted,
} from "./audio.js";

const SAVE_KEY = `mindcraft-web-save-v1-seed-${CONFIG.seed}`;
const MOUSE_SENSITIVITY = 0.0022;
const keys = new Set();
const $ = (id) => document.getElementById(id);

function loadSave() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    const saved = raw ? JSON.parse(raw) : null;
    return saved && saved.seed === CONFIG.seed ? saved : null;
  } catch {
    return null;                       // private mode or blocked storage: start a fresh world
  }
}

let resetting = false;

function writeSave(world) {
  if (resetting) return;
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(saveState(world)));
  } catch {
    // storage full or blocked: the game keeps working, it just does not persist
  }
}

function pretty(name) {
  return name.replace(/_/g, " ");
}

let gameMode = "survival"; // "survival" (mine to gather blocks, tool tiers) or "build" (safe single-block placement, no destroying)
let activeTool = null;     // "hammer" or null (uses HOTBAR[selected])
let showDebug = false;
let fps = 60, frameCount = 0, lastFpsTime = performance.now();

function activeItem() {
  return activeTool ? activeTool : HOTBAR[world.selected];
}

function buildHotbar(container) {
  container.innerHTML = "";

  // Hammer tool slot at index -1
  const hammerSlot = document.createElement("div");
  hammerSlot.className = "slot tool-slot";
  hammerSlot.id = "slot-hammer";
  hammerSlot.innerHTML = `<span class="key">H</span><span class="name">Hammer</span><span class="count">🔨</span>`;
  hammerSlot.addEventListener("mousedown", (e) => {
    e.stopPropagation();
    activeTool = activeTool === "hammer" ? null : "hammer";
    updateHotbar(container, world);
  });
  container.appendChild(hammerSlot);

  // Hotbar blocks 1-9
  HOTBAR.forEach((name, i) => {
    const slot = document.createElement("div");
    slot.className = "slot";
    slot.innerHTML = `<span class="key">${i + 1}</span><span class="name">${pretty(name)}</span><span class="count"></span>`;
    slot.addEventListener("mousedown", (e) => {
      e.stopPropagation();
      activeTool = null;
      selectSlot(world, i);
      updateHotbar(container, world);
    });
    container.appendChild(slot);
  });
}

function updateHotbar(container, world) {
  const hammerSlot = $("slot-hammer");
  if (hammerSlot) hammerSlot.classList.toggle("selected", activeTool === "hammer");

  HOTBAR.forEach((name, i) => {
    const slot = container.children[i + 1];
    if (!slot) return;
    slot.classList.toggle("selected", activeTool === null && i === world.selected);
    slot.querySelector(".count").textContent = world.inventory[name] ?? 0;
  });
}

function buildInventoryDrawer() {
  const grid = $("drawer-grid");
  if (!grid) return;
  grid.innerHTML = "";

  // Hammer chip
  const hammerChip = document.createElement("div");
  hammerChip.className = "chip";
  hammerChip.innerHTML = `<span class="chip-name">🔨 Hammer</span><span class="chip-count">Mining Tool</span>`;
  hammerChip.addEventListener("click", () => {
    activeTool = "hammer";
    $("inventory-drawer").hidden = true;
    updateHotbar($("hotbar"), world);
    flash("Equipped Hammer tool");
  });
  grid.appendChild(hammerChip);

  // All 21 placeable blocks
  PLACEABLE.forEach((name) => {
    const chip = document.createElement("div");
    chip.className = "chip";
    const count = world.inventory[name] ?? 0;
    chip.innerHTML = `<span class="chip-name">${pretty(name)}</span><span class="chip-count">${count} owned</span>`;
    chip.addEventListener("click", () => {
      activeTool = null;
      HOTBAR[world.selected] = name;
      $("inventory-drawer").hidden = true;
      buildHotbar($("hotbar"));
      updateHotbar($("hotbar"), world);
      flash(`Equipped ${pretty(name)} in slot ${world.selected + 1}`);
    });
    grid.appendChild(chip);
  });
}

let world, renderer, highlight, lastHud = 0;
let flashText = "", flashUntil = 0;

// Briefly replace the status line with a message (for example, an empty hotbar slot).
function flash(text, ms = 1800) {
  flashText = text;
  flashUntil = performance.now() + ms;
}

function applyChange(change) {
  if (!change) return;
  for (const k of change.chunks) {
    const [cx, cz] = k.split(",").map(Number);
    renderer.setChunk(world, cx, cz);
  }
}

function updateHighlight() {
  const hit = target(world);
  if (!hit) {
    highlight.visible = false;
    return;
  }
  const [x, y, z] = hit.cell;
  highlight.visible = true;
  highlight.position.set(x + 0.5, y + 0.5, z + 0.5);
}

function getCompassHeading(yaw) {
  let deg = (yaw * 180 / Math.PI) % 360;
  if (deg < 0) deg += 360;
  if (deg >= 315 || deg < 45) return "North (+Z)";
  if (deg >= 45 && deg < 135) return "East (+X)";
  if (deg >= 135 && deg < 225) return "South (-Z)";
  return "West (-X)";
}

function updateHud(now, hotbar) {
  if (now - lastHud < 100) return;
  lastHud = now;
  const [x, y, z] = world.player.pos.map((v) => Math.floor(v));
  const hit = target(world);
  const looking = hit ? `   |   looking at: ${pretty(blockAt(world, ...hit.cell) ?? "air")}` : "";
  const heldDisplay = `   |   held: ${pretty(activeItem())}`;
  const modeBadge = gameMode === "build" ? " [BUILD MODE]" : "";
  $("status").textContent = now < flashUntil ? flashText : `x ${x}  y ${y}  z ${z}${heldDisplay}${looking}${modeBadge}`;
  updateHotbar(hotbar, world);

  // Update F3 debug panel if visible
  const debugPanel = $("debug-panel");
  if (debugPanel && showDebug) {
    const biome = world.cols.get(x * 1000 + z)?.[1] ?? "ocean";
    debugPanel.innerHTML = `
      <div><strong>Mindcraft Debug (F3)</strong></div>
      <div>FPS: ${fps}</div>
      <div>XYZ: ${world.player.pos[0].toFixed(2)} / ${world.player.pos[1].toFixed(2)} / ${world.player.pos[2].toFixed(2)}</div>
      <div>Facing: ${getCompassHeading(world.player.yaw)}</div>
      <div>Biome: ${pretty(biome)}</div>
      <div>Mode: ${gameMode.toUpperCase()}</div>
      <div>Audio: ${isMuted() ? "MUTED" : "ON"}</div>
      <div>Active Item: ${pretty(activeItem())}</div>
    `;
  }
}

function doPlaceBlock() {
  const item = activeItem();
  if (item === "hammer") {
    flash("Select a block to place (1-9 or press E for inventory)");
    return;
  }
  const hit = target(world);
  let change = null;
  if (hit && (hit.normal[0] !== 0 || hit.normal[1] !== 0 || hit.normal[2] !== 0)) {
    const [x, y, z] = [hit.cell[0] + hit.normal[0], hit.cell[1] + hit.normal[1], hit.cell[2] + hit.normal[2]];
    change = placeBlock(world, x, y, z, item);
    if (change) {
      applyChange(change);
      playPlace();
    }
  }
  if (!change && (world.inventory[item] || 0) <= 0) {
    flash(`No ${pretty(item)} left`);
  }
}

function doBreakBlock() {
  const item = activeItem();
  const res = actBreak(world, item);
  if (res?.refused === "tool_required") {
    flash(`Requires a Hammer to break ${pretty(res.block)}! (Press H to equip)`);
  } else if (res?.refused === "monument") {
    flash("The MRINALL SAMAL monument is protected!");
  } else if (res && !res.refused) {
    applyChange(res);
    playBreak();
  }
}

function toggleGameMode() {
  gameMode = gameMode === "survival" ? "build" : "survival";
  world.gameMode = gameMode;
  const modeBtn = $("mode-btn");
  if (modeBtn) {
    modeBtn.textContent = gameMode === "build" ? "🔨 Build Mode" : "⛏️ Survival Mode";
    modeBtn.classList.toggle("active-build", gameMode === "build");
  }
  flash(gameMode === "build"
    ? "Build Mode: Place blocks one-by-one without destroying! (Press B to toggle)"
    : "Survival Mode: Break blocks to gather resources! (Hammer needed for stone)");
}

function setupInput(canvas, overlay) {
  const startPlaying = () => {
    if (document.pointerLockElement !== canvas) canvas.requestPointerLock?.();
  };
  overlay.addEventListener("click", startPlaying);
  canvas.addEventListener("click", startPlaying);

  document.addEventListener("pointerlockchange", () => {
    const locked = document.pointerLockElement === canvas;
    overlay.hidden = locked;
    if (locked) $("start-text").textContent = "Click to play";
    if (!locked) {
      keys.clear();
      writeSave(world);
    }
  });

  document.addEventListener("pointerlockerror", () => {
    $("start-text").textContent = "The browser did not allow mouse control. Click again.";
  });

  document.addEventListener("mousemove", (e) => {
    if (document.pointerLockElement !== canvas) return;
    look(world, -e.movementX * MOUSE_SENSITIVITY, -e.movementY * MOUSE_SENSITIVITY);
  });

  document.addEventListener("mousedown", (e) => {
    if (document.pointerLockElement !== canvas) return;
    if (e.button === 0) {
      // Left click
      if (gameMode === "build") {
        doPlaceBlock(); // In Build Mode: add blocks one-by-one safely without destroying!
      } else {
        doBreakBlock(); // In Survival Mode: break block with tool check
      }
    }
    if (e.button === 2) {
      // Right click: always place selected block
      doPlaceBlock();
    }
  });

  document.addEventListener("contextmenu", (e) => e.preventDefault());

  document.addEventListener("wheel", (e) => {
    if (document.pointerLockElement !== canvas) return;
    activeTool = null;
    const n = HOTBAR.length;
    selectSlot(world, (world.selected + (e.deltaY > 0 ? 1 : n - 1)) % n);
    updateHotbar($("hotbar"), world);
  }, { passive: true });

  const GAME_KEYS = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "Space", "ShiftLeft", "ShiftRight"]);
  document.addEventListener("keydown", (e) => {
    // Hotbar 1-9
    if (/^Digit[1-9]$/.test(e.code)) {
      activeTool = null;
      selectSlot(world, Number(e.code.slice(5)) - 1);
      updateHotbar($("hotbar"), world);
    }
    // Key H: Toggle Hammer tool
    if (e.code === "KeyH") {
      activeTool = activeTool === "hammer" ? null : "hammer";
      updateHotbar($("hotbar"), world);
      flash(activeTool === "hammer" ? "Equipped Hammer tool" : `Switched to ${pretty(HOTBAR[world.selected])}`);
    }
    // Key B: Toggle Build / Survival mode
    if (e.code === "KeyB") {
      toggleGameMode();
    }
    // Key M: Toggle Sound
    if (e.code === "KeyM") {
      const muted = toggleMute();
      flash(muted ? "Sound: MUTED (Press M to unmute)" : "Sound: ON");
      const muteBtn = $("mute-btn");
      if (muteBtn) muteBtn.textContent = muted ? "🔇 Muted" : "🔊 Sound";
    }
    // Key E: Open full inventory drawer
    if (e.code === "KeyE") {
      const drawer = $("inventory-drawer");
      if (drawer) {
        drawer.hidden = !drawer.hidden;
        if (!drawer.hidden) {
          buildInventoryDrawer();
          document.exitPointerLock?.();
        }
      }
    }
    // Key F3: Toggle debug info
    if (e.code === "F3") {
      e.preventDefault();
      showDebug = !showDebug;
      $("debug-panel").hidden = !showDebug;
    }
    // Key F: Toggle Fullscreen
    if (e.code === "KeyF" && !e.ctrlKey && !e.metaKey) {
      if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
      else document.exitFullscreen?.().catch(() => {});
    }

    if (GAME_KEYS.has(e.code)) {
      keys.add(e.code);
      if (e.code === "Space") e.preventDefault();
    }
  });

  document.addEventListener("keyup", (e) => keys.delete(e.code));
  window.addEventListener("blur", () => keys.clear());
  window.addEventListener("pagehide", () => writeSave(world));
  document.addEventListener("visibilitychange", () => { if (document.hidden) writeSave(world); });

  // Top Bar button handlers
  $("mode-btn")?.addEventListener("click", (e) => { e.stopPropagation(); toggleGameMode(); });
  $("mute-btn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    const muted = toggleMute();
    flash(muted ? "Sound: MUTED" : "Sound: ON");
    $("mute-btn").textContent = muted ? "🔇 Muted" : "🔊 Sound";
  });
  $("inv-btn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    const drawer = $("inventory-drawer");
    drawer.hidden = !drawer.hidden;
    if (!drawer.hidden) buildInventoryDrawer();
  });
  $("drawer-close")?.addEventListener("click", (e) => {
    e.stopPropagation();
    $("inventory-drawer").hidden = true;
  });
  $("f3-btn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    showDebug = !showDebug;
    $("debug-panel").hidden = !showDebug;
  });
  $("fullscreen-btn")?.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
    else document.exitFullscreen?.().catch(() => {});
  });
  $("reset")?.addEventListener("click", (e) => {
    e.stopPropagation();
    resetting = true;
    try { localStorage.removeItem(SAVE_KEY); } catch { /* nothing stored */ }
    location.reload();
  });
}

const STEP = 1 / 60;                       // physics runs at a fixed 60 steps per second

function frame(now, state) {
  // Calculate FPS
  frameCount++;
  if (now - lastFpsTime >= 1000) {
    fps = frameCount;
    frameCount = 0;
    lastFpsTime = now;
  }

  // Accumulate real time and take fixed steps, so movement speed does not depend on the frame rate.
  state.acc = Math.min(state.acc + (now - state.last) / 1000, 0.25);
  state.last = now;
  const locked = document.pointerLockElement === state.canvas;

  const panel = $("overlay");
  if (panel.hidden !== locked) panel.hidden = locked;
  if (!locked && keys.size) keys.clear();
  const k = keys;
  const input = {
    fwd: (locked && k.has("KeyW") ? 1 : 0) - (locked && k.has("KeyS") ? 1 : 0),
    strafe: (locked && k.has("KeyD") ? 1 : 0) - (locked && k.has("KeyA") ? 1 : 0),
    jump: locked && k.has("Space"),
    sprint: locked && (k.has("ShiftLeft") || k.has("ShiftRight")),
  };

  // Sound triggers for movement
  if (locked) {
    if (input.jump && (world.player.onGround || inWater(world, world.player.pos[0], world.player.pos[1], world.player.pos[2]))) {
      playJump();
    }
    if ((input.fwd !== 0 || input.strafe !== 0) && world.player.onGround) {
      playStep();
    }
  }

  while (state.acc >= STEP) {
    playerUpdate(world, STEP, input);
    applyChange({ chunks: updateFalling(world, STEP) });
    state.acc -= STEP;
  }
  renderer.updateFalling(world);
  const underwater = renderer.updateCamera(world);
  $("underwater").hidden = !underwater;

  if (underwater !== state.lastUnderwater) {
    playSplash();
    state.lastUnderwater = underwater;
  }

  const currentItem = activeItem();
  renderer.updateHeld(currentItem, world.player.swing);
  if (!locked) {
    highlight.visible = false;
    renderer.placementGhost.visible = false;
  } else {
    updateHighlight();
    // Update placement preview ghost box
    const hit = target(world);
    const canPlace = hit && currentItem !== "hammer" && (world.inventory[currentItem] || 0) > 0;
    renderer.updatePlacementPreview(hit, currentItem, canPlace);
  }

  renderer.render();
  updateHud(now, state.hotbar);
  if (now - state.lastSave > 5000) {
    writeSave(world);
    state.lastSave = now;
  }
  requestAnimationFrame((t) => frame(t, state));
}

function start() {
  const canvas = $("game");
  const overlay = $("overlay");
  const loading = $("loading");
  const hotbar = $("hotbar");

  if (!globalThis.WebGLRenderingContext) {
    loading.textContent = "This browser has no WebGL. Try a current Chrome, Edge, Firefox or Safari.";
    return;
  }

  const saved = loadSave();
  world = createWorld(CONFIG, saved, { mode: saved?.gameMode || "survival" });
  gameMode = world.gameMode || "survival";
  const modeBtn = $("mode-btn");
  if (modeBtn) {
    modeBtn.textContent = gameMode === "build" ? "🔨 Build Mode" : "⛏️ Survival Mode";
    modeBtn.classList.toggle("active-build", gameMode === "build");
  }

  renderer = new WorldRenderer(canvas, buildAtlas());
  const resize = () => renderer.resize(window.innerWidth, window.innerHeight);
  window.addEventListener("resize", resize);
  resize();

  highlight = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(1.01, 1.01, 1.01)),
    new THREE.LineBasicMaterial({ color: 0x111111, transparent: true, opacity: 0.8 }),
  );
  highlight.visible = false;
  renderer.scene.add(highlight);

  buildHotbar(hotbar);
  setupInput(canvas, overlay);

  setTimeout(() => {
    renderer.buildAll(world);
    // Handle for the browser console and automated tests: window.mindcraft.world, .breakBlock(), .placeBlock()
    globalThis.mindcraft = {
      world, renderer,
      breakBlock: () => {
        const res = actBreak(world, activeItem());
        if (res && !res.refused) applyChange(res);
        return res;
      },
      placeBlock: () => {
        const res = actPlace(world);
        if (res) applyChange(res);
        return res;
      },
    };
    loading.hidden = true;
    overlay.hidden = false;
    const state = { canvas, hotbar, last: performance.now(), acc: 0, lastSave: performance.now(), lastUnderwater: false };
    requestAnimationFrame((t) => frame(t, state));
  }, 30);
}

start();
