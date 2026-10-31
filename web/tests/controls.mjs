// Controls test in Chrome: checks each control against the camera the player actually sees.
// Run it the same way as tests/browser.mjs (see README.md). Needs the site served on URL.

import puppeteer from "puppeteer-core";

const url = process.env.URL || "http://127.0.0.1:8080/";
const chrome = process.env.CHROME_PATH || "google-chrome";
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  args: ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--window-size=1280,720"],
  defaultViewport: { width: 1280, height: 720 },
});
let page = await browser.newPage();
const errors = [];
const watch = (p) => {
  p.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  p.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
};
watch(page);

// three.js camera basis, read from the rendered camera: columns of matrixWorld
const basis = () => page.evaluate(() => {
  const m = globalThis.mindcraft.renderer.camera.matrixWorld.elements;
  return { right: [m[0], m[1], m[2]], up: [m[4], m[5], m[6]], forward: [-m[8], -m[9], -m[10]] };
});
const playerState = () => page.evaluate(() => {
  const w = globalThis.mindcraft.world;
  return { pos: w.player.pos.slice(), yaw: w.player.yaw, pitch: w.player.pitch };
});
const setView = (yaw, pitch) => page.evaluate((y, p) => {
  const w = globalThis.mindcraft.world;
  w.player.yaw = y;
  w.player.pitch = p;
}, yaw, pitch);
const moveMouse = (dx, dy) => page.evaluate((x, y) => {
  document.dispatchEvent(new MouseEvent("mousemove", { movementX: x, movementY: y }));
}, dx, dy);
const hold = async (code, ms = 800) => {
  await page.keyboard.down(code);
  await pause(ms);
  await page.keyboard.up(code);
  await pause(120);
};
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const flat = (v) => { const n = Math.hypot(v[0], v[2]); return [v[0] / n, 0, v[2] / n]; };

const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"} ${name} ${detail}`.trimEnd()); };

await page.goto(url, { waitUntil: "load" });
await page.waitForFunction(() => globalThis.mindcraft, { timeout: 120000 });
await page.mouse.click(640, 360);                       // start: pointer lock
await page.waitForFunction(() => document.pointerLockElement?.id === "game" && document.getElementById("overlay").hidden,
  { timeout: 15000 }).catch(() => {});   // the game updates this on a frame, so allow a few seconds
const locked = await page.evaluate(() => document.pointerLockElement?.id === "game");
check("the start click locks the mouse", locked);

// mouse right turns the view to the right
await setView(0, 0);
await pause(200);
const b0 = await basis();
await moveMouse(60, 0);
await pause(250);
const b1 = await basis();
const turned = dot([b1.forward[0] - b0.forward[0], 0, b1.forward[2] - b0.forward[2]], flat(b0.right));
check("mouse right turns the view right", turned > 0, `turn toward right = ${turned.toFixed(3)}`);

// mouse up looks up
await setView(0, 0);
await pause(100);
await moveMouse(0, -60);
await pause(200);
const pitchUp = (await playerState()).pitch;
check("mouse up looks up", pitchUp > 0, `pitch=${pitchUp.toFixed(3)}`);
const looking = await basis();
check("the camera tilts up when the mouse moves up", looking.forward[1] > 0.05, `forward.y=${looking.forward[1].toFixed(3)}`);
await setView(0, 0);

// movement: each key against the view's own right and forward
const moves = [["KeyD", "right", 1], ["KeyA", "left", -1], ["KeyW", "forward", 1], ["KeyS", "backward", -1]];
for (const [code, name, sign] of moves) {
  await setView(0, 0);
  await pause(150);
  const v = await basis();
  const before = (await playerState()).pos;
  await hold(code);
  const after = (await playerState()).pos;
  const d = [after[0] - before[0], 0, after[2] - before[2]];
  const axis = name === "right" || name === "left" ? flat(v.right) : flat(v.forward);
  const along = dot(d, axis) * sign;
  // the headless renderer runs slowly, so only the direction is checked strictly
  check(`${code} moves ${name} on screen`, along > 0.2, `${along.toFixed(2)} m along ${name}`);
}

// Esc releases the mouse and brings the start panel back; a click locks it again
await page.evaluate(() => document.exitPointerLock());
await pause(400);
const shown = await page.evaluate(() => !document.getElementById("overlay").hidden);
check("Esc shows the start panel again", shown);
await page.mouse.click(640, 360);
await page.waitForFunction(() => document.pointerLockElement?.id === "game", { timeout: 15000 }).catch(() => {});
check("clicking again locks the mouse", await page.evaluate(() => document.pointerLockElement?.id === "game"));

// an empty slot says so
await page.evaluate(() => { globalThis.mindcraft.world.inventory.stone = 0; globalThis.mindcraft.world.selected = 0; });
await page.evaluate(() => document.dispatchEvent(new MouseEvent("mousedown", { button: 2 })));
await page.waitForFunction(() => document.getElementById("status").textContent.includes("No stone left"), { timeout: 8000 }).catch(() => {});
const status = await page.evaluate(() => document.getElementById("status").textContent);
check("an empty slot shows a message", status.includes("No stone left"), `status="${status}"`);

// New world really starts over: break a block, reset, the drop is gone after reload
await setView(0, -0.45);
await pause(150);
await page.evaluate(() => globalThis.mindcraft.breakBlock());
await pause(200);
const sandBefore = await page.evaluate(() => globalThis.mindcraft.world.inventory.sand);
await Promise.all([
  page.waitForNavigation({ waitUntil: "load" }),
  page.evaluate(() => document.getElementById("reset").click()),
]);
await page.waitForFunction(() => globalThis.mindcraft, { timeout: 120000 });
const sandAfter = await page.evaluate(() => globalThis.mindcraft.world.inventory.sand);
check("New world forgets the changes", sandBefore === 65 && sandAfter === 64, `sand ${sandBefore} before, ${sandAfter} after reset`);

check("no page errors", errors.length === 0, errors.slice(0, 4).join(" | "));
await browser.close();
process.exit(results.every(Boolean) ? 0 : 1);
