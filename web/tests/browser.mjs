// Browser test: loads the page in Chrome, breaks and places blocks through the page, and checks
// the rendered mesh, the inventory, the hotbar and the console. Needs puppeteer-core and Chrome:
//   npm install --no-save puppeteer-core
//   CHROME_PATH=/usr/bin/google-chrome URL=http://127.0.0.1:8080/ node tests/browser.mjs
// Serve the site first, e.g.:  python3 -m http.server 8080   (from the web/ folder)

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
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });

await page.goto(url, { waitUntil: "load" });
await page.waitForFunction(() => globalThis.mindcraft, { timeout: 120000 });

// A checksum of every vertex position: a break and a place can add and remove the same number
// of faces, so the triangle count alone is not enough.
const meshState = () => page.evaluate(() => {
  let tris = 0, sum = 0;
  globalThis.mindcraft.renderer.chunkGroup.traverse((o) => {
    if (!o.geometry) return;
    const pos = o.geometry.attributes.position.array;
    tris += pos.length / 9;
    for (let i = 0; i < pos.length; i++) sum += pos[i] * ((i % 7) + 1);
  });
  return { tris: Math.round(tris), sum: sum.toFixed(3) };
});
const gameState = () => page.evaluate(() => {
  const w = globalThis.mindcraft.world;
  return { pos: w.player.pos.slice(), selected: w.selected, inv: { ...w.inventory } };
});

// The start panel covers the canvas, so a click in the middle of the page must start the game.
await page.mouse.click(640, 360);
await page.waitForFunction(() => document.pointerLockElement?.id === "game" && document.getElementById("overlay").hidden,
  { timeout: 15000 }).catch(() => {});   // the game updates this on a frame, so allow a few seconds
const started = await page.evaluate(() => document.pointerLockElement?.id === "game" && document.getElementById("overlay").hidden);

await page.evaluate(() => { const w = globalThis.mindcraft.world; w.player.yaw = 0; w.player.pitch = -0.45; });
await pause(800);
const m0 = await meshState(), g0 = await gameState();

await page.evaluate(() => globalThis.mindcraft.breakBlock());
await pause(300);
const m1 = await meshState(), g1 = await gameState();

await page.keyboard.press("Digit2");
await page.evaluate(() => globalThis.mindcraft.placeBlock());
await pause(300);
const m2 = await meshState(), g2 = await gameState();

const checks = [
  ["a click on the start panel starts the game", started, ""],
  ["break changes the rendered mesh", JSON.stringify(m1) !== JSON.stringify(m0), `${JSON.stringify(m0)} -> ${JSON.stringify(m1)}`],
  ["break adds its drop to the inventory", JSON.stringify(g1.inv) !== JSON.stringify(g0.inv), ""],
  ["number keys select a slot", g2.selected === 1, `selected=${g2.selected}`],
  ["place changes the rendered mesh", JSON.stringify(m2) !== JSON.stringify(m1), ""],
  ["place uses the selected block", g2.inv.dirt === g1.inv.dirt - 1, `dirt ${g1.inv.dirt} -> ${g2.inv.dirt}`],
  ["the player stays on the ground", g2.pos[1] >= 18, `pos=${g2.pos}`],
  ["no console or page errors", errors.length === 0, errors.slice(0, 5).join(" | ")],
];
for (const [name, ok, detail] of checks) console.log(`${ok ? "PASS" : "FAIL"} ${name} ${detail}`.trimEnd());
await browser.close();
process.exit(checks.every((c) => c[1]) ? 0 : 1);
