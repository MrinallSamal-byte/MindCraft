# Voxel World (browser version)

A playable Minecraft-style voxel world that runs in a web browser. It is a port of the Blender
world in `../blender/mc/`: the same seed gives the same terrain, biomes, caves, ores, trees and
props (checked against the Blender build; see `tests/world.test.mjs`).

Walk, jump, break and place blocks, choose from a hotbar. Your changes are saved in your browser.

Look north from the spawn point: a plateau rises with **MRINALL SAMAL / EDITION** carved in marble on its face.

## Play it locally

The page uses ES modules, so it must be served over HTTP (opening `index.html` from disk will not work):

```bash
cd web
python3 -m http.server 8080
# then open http://localhost:8080
```

Any static file server works the same way.

## Controls

| Action | Input |
| --- | --- |
| Start / look around | Click the page, then move the mouse |
| Move | W A S D |
| Jump | Space |
| Sprint | Shift |
| Break a block | Left click |
| Place the selected block | Right click |
| Choose a block | 1 to 9, or the mouse wheel |
| Release the mouse | Esc |
| Forget your changes and start again | "New world" (top right) |

Best on a desktop browser with a keyboard and mouse. Touch controls are not implemented.

## Deploy it

The site is static: `index.html`, `css/`, `js/`. Upload the contents of the `web/` folder to any
static host. Three.js is loaded from jsDelivr (pinned to `three@0.160.0` in `index.html`), so
visitors need internet access for the first load.

- **GitHub Pages:** push `web/` (or make it the publishing folder), then enable Pages for the branch.
- **Netlify:** drag the `web/` folder onto the Netlify deploy page. No build step.
- **Vercel:** import the project and set the output directory to `web` (no build command).

No server code is needed. Each visitor's edits are stored in their own browser (`localStorage`).

## Tests

```bash
cd web
npm test                              # world logic, noise and random numbers, no browser needed
npm install --no-save puppeteer-core  # once, for the browser test
CHROME_PATH=/usr/bin/google-chrome node tests/browser.mjs   # needs the site served on port 8080
CHROME_PATH=/usr/bin/google-chrome node tests/controls.mjs  # mouse, keys, Esc, empty slots, New world
```

`npm test` checks the random generator and noise against Python's values, the generated world
against the Blender build (voxel count, trees, biomes, every prop count), and the gameplay rules:
break and place, prop support, gravity, jumps, walls, and save and reload.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | The page, controls card and HUD markup |
| `css/style.css` | Layout and HUD styling |
| `js/random.js` | Python-compatible random numbers (Mersenne Twister) |
| `js/world.js` | Terrain generation, editing, raycast, inventory, player physics. No DOM or three.js |
| `js/atlas.js` | Pixel-art textures drawn at runtime on a canvas, so there are no image files |
| `js/render.js` | three.js: chunk meshes, props, sky, sea, sun, fog, camera, held block |
| `js/main.js` | Input, pointer lock, HUD, the game loop and saving |
| `tests/world.test.mjs` | Unit tests for the world logic (`npm test`) |
| `tests/browser.mjs` | End-to-end test in Chrome: start, break, place, hotbar |
| `tests/controls.mjs` | Control test in Chrome: mouse turn, movement directions, Esc, New world |

## What is different from the Blender version

- First-person only. The Blender scene has a visible character model.
- Textures are drawn procedurally at runtime, not LabPBR packs. No caustics, subsurface or volumetric fog.
- Fog is simple distance fog. There are no shadows, and torches have no light sources.
- Plants are crossed planes, to keep the page fast.
- Water moves in waves, catches the sun, and turns blue with short visibility when you go under it.
- Clouds and a sun drift in the sky. The sea runs to the horizon.
- Rendering is tuned for a desktop browser.
