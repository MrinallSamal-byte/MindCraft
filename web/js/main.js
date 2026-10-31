// Browser entry point: input, pointer lock, HUD, the game loop and saving to this browser.
// Everything game-related lives in world.js and render.js; this file wires them to the page.

import * as THREE from "three";
import { buildAtlas } from "./atlas.js";
import { WorldRenderer } from "./render.js";
import {
  CONFIG, HOTBAR, blockAt, createWorld, playerUpdate, updateFalling, look, actBreak, actPlace,
  selectSlot, saveState, target,
} from "./world.js";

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

function buildHotbar(container) {
  container.innerHTML = "";
  HOTBAR.forEach((name, i) => {
    const slot = document.createElement("div");
    slot.className = "slot";
    slot.innerHTML = `<span class="key">${i + 1}</span><span class="name">${pretty(name)}</span><span class="count"></span>`;
    slot.addEventListener("mousedown", (e) => { e.stopPropagation(); selectSlot(world, i); });
    container.appendChild(slot);
  });
}

function updateHotbar(container, world) {
  [...container.children].forEach((slot, i) => {
    slot.classList.toggle("selected", i === world.selected);
    slot.querySelector(".count").textContent = world.inventory[HOTBAR[i]] ?? 0;
  });
}

let world, renderer, highlight, lastHud = 0;
let flashText = "", flashUntil = 0;

// Briefly replace the status line with a message (for example, an empty hotbar slot).
function flash(text, ms = 1500) {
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

function updateHud(now, hotbar) {
  if (now - lastHud < 100) return;
  lastHud = now;
  const [x, y, z] = world.player.pos.map((v) => Math.floor(v));
  const hit = target(world);
  const looking = hit ? `   |   looking at: ${pretty(blockAt(world, ...hit.cell) ?? "air")}` : "";
  $("status").textContent = now < flashUntil ? flashText : `x ${x}  y ${y}  z ${z}${looking}`;
  updateHotbar(hotbar, world);
}

function setupInput(canvas, overlay) {
  // The start panel covers the canvas, so clicks on it must start the game too.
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
    if (e.button === 0) applyChange(actBreak(world));
    if (e.button === 2) {
      const change = actPlace(world);
      applyChange(change);
      if (!change && world.inventory[HOTBAR[world.selected]] <= 0) {
        flash(`No ${pretty(HOTBAR[world.selected])} left`);
      }
    }
  });
  document.addEventListener("contextmenu", (e) => e.preventDefault());
  document.addEventListener("wheel", (e) => {
    if (document.pointerLockElement !== canvas) return;
    const n = HOTBAR.length;
    selectSlot(world, (world.selected + (e.deltaY > 0 ? 1 : n - 1)) % n);
  }, { passive: true });

  const GAME_KEYS = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "Space", "ShiftLeft", "ShiftRight"]);
  document.addEventListener("keydown", (e) => {
    if (/^Digit[1-9]$/.test(e.code)) selectSlot(world, Number(e.code.slice(5)) - 1);
    if (GAME_KEYS.has(e.code)) {
      keys.add(e.code);
      if (e.code === "Space") e.preventDefault();
    }
  });
  document.addEventListener("keyup", (e) => keys.delete(e.code));
  window.addEventListener("blur", () => keys.clear());
  window.addEventListener("pagehide", () => writeSave(world));
  document.addEventListener("visibilitychange", () => { if (document.hidden) writeSave(world); });
  $("reset").addEventListener("click", (e) => {
    e.stopPropagation();
    resetting = true;
    try { localStorage.removeItem(SAVE_KEY); } catch { /* nothing stored */ }
    location.reload();
  });
}

const STEP = 1 / 60;                       // physics runs at a fixed 60 steps per second

function frame(now, state) {
  // Accumulate real time and take fixed steps, so movement speed does not depend on the frame rate.
  // The accumulator is capped so a stalled tab does not replay seconds of movement at once.
  state.acc = Math.min(state.acc + (now - state.last) / 1000, 0.25);
  state.last = now;
  const locked = document.pointerLockElement === state.canvas;
  // Follow the real lock state every frame: a pointerlockchange event can arrive late or not at all,
  // and the start panel must never stay on top of a game that already has the mouse.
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
  while (state.acc >= STEP) {
    playerUpdate(world, STEP, input);
    applyChange({ chunks: updateFalling(world, STEP) });
    state.acc -= STEP;
  }
  renderer.updateFalling(world);
  const underwater = renderer.updateCamera(world);
  $("underwater").hidden = !underwater;
  renderer.updateHeld(HOTBAR[world.selected], world.player.swing);
  updateHighlight();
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
  world = createWorld(CONFIG, saved);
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
  // let the loading text paint before the synchronous mesh build
  setTimeout(() => {
    renderer.buildAll(world);
    // Handle for the browser console and for automated checks: window.mindcraft.world, .breakBlock(), .placeBlock()
    globalThis.mindcraft = {
      world, renderer,
      breakBlock: () => applyChange(actBreak(world)),
      placeBlock: () => applyChange(actPlace(world)),
    };
    loading.hidden = true;
    overlay.hidden = false;
    const state = { canvas, hotbar, last: performance.now(), acc: 0, lastSave: performance.now() };
    requestAnimationFrame((t) => frame(t, state));
  }, 30);
}

start();
