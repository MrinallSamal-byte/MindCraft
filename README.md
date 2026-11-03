# Mindcraft ⛏️

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js CI](https://img.shields.io/badge/Node.js-18+-green.svg)](web/package.json)
[![Three.js](https://img.shields.io/badge/Three.js-0.160.0-black.svg)](https://threejs.org/)
[![Blender 3D](https://img.shields.io/badge/Blender-5.2+-orange.svg)](https://www.blender.org/)
[![Tests](https://img.shields.io/badge/Tests-23%2F23%20Passing-brightgreen.svg)](web/tests/world.test.mjs)

A high-performance, playable Minecraft-style voxel engine featuring twin implementations:
1. **Interactive Web Engine** (`web/`): Runs directly in any desktop browser via WebGL and Three.js. Includes procedural Mersenne Twister terrain generation, cave networks, biomes, dynamic wave shaders, realistic tree felling physics, synthesized Web Audio sound FX, and local persistence.
2. **High-Fidelity Blender Engine** (`blender/`): Generates the identical 3D world in Blender Cycles/Eevee sharing the exact seed (`1337`), noise arithmetic, voxel counts, biomes, and prop placement.

North of the spawn point, look across the plains to see the mountain plateau with **MRINALL SAMAL / EDITION** carved in marble on its cliff face.

---

## 🌟 Key Features

- **Dual-Engine Mathematical Parity**: The same seed produces the identical world across Python/Blender and JavaScript/Three.js (196,189 voxels, 62 trees, identical biomes and prop placement verified by automated test suites).
- **⛏️ Survival Resource Gathering (Mine to Build)**: Breaking blocks gathers materials into your inventory. You place only as many blocks as you have mined.
- **🔨 Tool & Hammer Tier System**: Soft blocks (dirt, sand, gravel, snow, leaves) can be broken by hand. Hard blocks (stone, sandstone, marble, diamond ore, gold ore, emerald ore, iron ore, coal ore) require a **Hammer** tool to break.
- **🛡️ Safe Build Mode**: Toggleable one-click placement mode (`B` key) allowing players to add blocks one-by-one with standard Left-Click while disabling block destruction, protecting the world from vandalism.
- **🌊 Dynamic Water Flow Physics**: Breaking blocks adjacent to or below water triggers dynamic fluid simulation, instantly flowing into and flooding empty voxel cavities.
- **🏊 Ocean Swimming & World Boundary Barrier**: Fluid buoyancy provides realistic swimming physics (`Space` to swim up, gentle terminal sinking velocity). Ocean perimeter barrier prevents falling off into the void.
- **🌲 Physics-Driven Tree Felling**: Chopping a tree trunk causes unsupported logs to topple over with realistic rotational physics or fall straight down, piling up leaves on the ground.
- **🔊 Zero-Asset Procedural Web Audio**: 100% procedural sound synthesis using the Web Audio API—retro block pops, crunching destruction, footsteps, water splashes, and jump swoops with mute toggle (`M`).
- **🎒 21-Block Inventory Drawer**: Press `E` to view and equip all 21 placeable block types (marble, diamond ore, spruce logs, etc.) into your active hotbar.
- **ℹ️ Real-time F3 Debug Overlay**: Displays live FPS, player coordinates (`X, Y, Z`), compass facing direction (`North`, `South`, `East`, `West`), and current biome name.
- **💾 Auto-Save & Reset**: All world modifications and player coordinates persist in `localStorage` every 5 seconds. Reset to a fresh world with one click.

---

## 🎮 Controls

| Action | Input | Description |
| :--- | :--- | :--- |
| **Move** | <kbd>W</kbd> <kbd>A</kbd> <kbd>S</kbd> <kbd>D</kbd> | Walk forward, left, backward, right |
| **Jump / Swim Up** | <kbd>Space</kbd> | Jump on land; hold in water to swim upward |
| **Sprint** | <kbd>Shift</kbd> | Increase movement speed |
| **Look Around** | Mouse | First-person camera look (requires pointer lock) |
| **Break Block** | Left Click | Break targeted block (Hammer required for stone/ores in Survival) |
| **Place Block** | Right Click | Place currently selected block (consumes from inventory) |
| **Equip Hammer** | <kbd>H</kbd> | Toggle between Hammer tool and building block |
| **Select Slot** | <kbd>1</kbd> – <kbd>9</kbd> or Scroll | Switch active hotbar block |
| **Toggle Build Mode** | <kbd>B</kbd> | Switch between Survival Mode and Safe Build Mode |
| **All 21 Blocks** | <kbd>E</kbd> | Open full inventory drawer to equip any block |
| **Toggle Sound** | <kbd>M</kbd> | Mute or unmute procedural Web Audio sound FX |
| **Debug Info** | <kbd>F3</kbd> | Toggle FPS, Coordinates, Biome, and Compass HUD |
| **Fullscreen** | <kbd>F</kbd> | Toggle full-screen display |
| **Release Mouse** | <kbd>Esc</kbd> | Release mouse pointer lock and show start card |
| **Reset World** | **New World** button | Clear `localStorage` edits and reload fresh world |

---

## 🏛️ System Architecture

### 1. Dual-Engine Ecosystem
```mermaid
graph TD
    subgraph SeedCore ["Shared Procedural Math & Seed (1337)"]
        Seed["Mersenne Twister PRNG (PyRandom)"]
        Noise["FBM Simplex / Value Noise"]
        WorldMath["Terrain Heightmap, Biomes, Caves & Lettering"]
    end

    subgraph WebEngine ["Interactive Web Engine (web/)"]
        HTML["index.html (HUD & Canvas)"]
        WorldJS["world.js (Voxel Grid, Raycast, Physics)"]
        AtlasJS["atlas.js (Procedural 16x16 Pixel-Art Textures)"]
        RenderJS["render.js (Three.js Chunks & Water Shaders)"]
        MainJS["main.js (Input, Pointer Lock, Game Loop)"]
        AudioJS["audio.js (Synthesized Web Audio FX)"]
    end

    subgraph BlenderEngine ["Blender 3D Pipeline (blender/mc/)"]
        PythonCore["core.py (World Generator & Mesher)"]
        ScenePy["scene.py (Lighting & Cycles Camera)"]
        CharacterPy["character.py (3D Character Model)"]
        RunPy["run.py (Headless Build & Selftest)"]
    end

    SeedCore --> WorldJS
    SeedCore --> PythonCore
    WorldJS --> MainJS
    AtlasJS --> RenderJS
    RenderJS --> MainJS
    AudioJS --> MainJS
    HTML --> MainJS
    PythonCore --> ScenePy --> RunPy
    CharacterPy --> ScenePy
```

### 2. Game Loop & Physics Pipeline
```mermaid
flowchart TD
    FrameTick["Frame Tick (60 Hz Fixed-Step)"] --> InputPoll["Poll Input Keys & Mouse Movement"]
    InputPoll --> BoundCheck{"Near Ocean Boundary?<br/>(x in [1, 95], z in [1, 95])"}
    BoundCheck -- "Yes" --> ClampEdge["Clamp Horizontal Movement (No Void Fall)"]
    BoundCheck -- "No" --> MovePlayer["Allow Horizontal Movement"]
    
    ClampEdge --> FluidCheck{"Submerged in Water?"}
    MovePlayer --> FluidCheck
    
    FluidCheck -- "Yes" --> SwimPhysics["Buoyancy: Dampen Fall to -2.5 m/s<br/>Spacebar swims up (+3.8 m/s)"]
    FluidCheck -- "No" --> LandPhysics["Standard Gravity (-32 m/s²) & Ground Collision"]
    
    SwimPhysics --> TreePhysics["Falling Tree Physics Simulation (topple / drop)"]
    LandPhysics --> TreePhysics
    
    TreePhysics --> RaycastTarget["Amanatides-Woo Voxel Raycast (reach: 5.0)"]
    RaycastTarget --> RenderMesh["Three.js Render (Chunks, Water Waves, Sun, Fog)"]
    RenderMesh --> AudioTrigger["Synthesized Sound Output"]
    AudioTrigger --> AutoSave["Auto-Save to localStorage every 5s"]
```

### 3. Tool Tier & Water Flow Resolution
```mermaid
flowchart TD
    Action["Player breaks block at (x, y, z)"] --> CheckSolid{"Is cell solid and breakable?"}
    CheckSolid -- "No (Air / Water / Bedrock)" --> DoNothing["Action Ignored"]
    CheckSolid -- "Yes" --> MonumentCheck{"Is Monument Marble?"}
    
    MonumentCheck -- "Yes" --> ProtectMon["Refuse: Monument is Protected"]
    MonumentCheck -- "No" --> HardnessCheck{"Is Stone, Ore, or Marble?"}
    
    HardnessCheck -- "Yes" --> CheckHammer{"Is held item a Hammer?"}
    CheckHammer -- "No" --> FlashTool["Refuse: Flash 'Requires a Hammer!'"]
    CheckHammer -- "Yes" --> BreakAllowed["Remove block & drop item to inventory (+1)"]
    HardnessCheck -- "No (Soft: dirt, sand, leaves)" --> BreakAllowed
    
    BreakAllowed --> WaterAdjCheck{"Adjacent to water <= seaLevel<br/>OR water directly above?"}
    WaterAdjCheck -- "Yes" --> FlowWater["Fill cell with water & flood connected low cells"]
    WaterAdjCheck -- "No" --> DirtyChunks["Mark chunks dirty & re-mesh"]
    FlowWater --> DirtyChunks
```

---

## 🚀 Getting Started

### Play Locally

Because the web engine uses modern ES modules, it must be served over HTTP:

```bash
cd web
python3 -m http.server 8080
```

Open `http://localhost:8080` in your browser. Any static web server works.

### Deploy to the Web

The `web/` directory is completely static:
- **Vercel**: Import this repository. The `vercel.json` file automatically configures the output directory to `web/`.
- **GitHub Pages**: Set GitHub Pages to publish from the `web/` folder or root on your branch.
- **Netlify**: Drag and drop the `web/` folder onto Netlify. No build command required.

---

## 🎨 Blender 3D Engine

The repository includes a complete Python pipeline for building and rendering the identical voxel world in Blender.

### Run Headless Blender Build & Render
```bash
blender -b -P blender/mc/run.py -- --out /tmp/render.png --samples 64 --res 1280 720
```

### Run Blender Selftest
```bash
blender -b -P blender/mc/run.py -- --selftest
```
Verifies world generation, raycasting, block editing, tree felling, character physics, and Anvil region import (13/13 passing).

---

## 🧪 Testing & Verification

Mindcraft includes extensive automated test suites:

```bash
# Run web engine unit tests (Node.js 18+)
cd web
npm test
```

### Test Suite Coverage:
- **Random & Noise**: Verified bit-for-bit against Python's `random` module and `core.py`.
- **World Generation**: Voxel count (196,189), tree count (62), biomes, and props verified against Blender build.
- **Monument Alignment**: Checks marble lettering coordinate cells and spawn viewing angle.
- **Tool Tiers**: Confirms hard blocks (stone/ores) cannot be broken with soft items and require a Hammer.
- **Water Flow**: Confirms water dynamically floods cavities created near water at or below sea level.
- **Swimming Buoyancy**: Validates terminal sinking velocity damping and upward swimming impulse.
- **Ocean Boundaries**: Confirms player cannot walk past the island perimeter into the void.
- **Tree Simulation**: Validates tree toppling, log landing, and mid-air saving/reloading.

---

## 📁 Project Structure

```
mindcraft/
├── .github/
│   └── workflows/
│       └── ci.yml               # GitHub Actions CI workflow
├── blender/
│   ├── mc/
│   │   ├── character.py         # Player character model & rig
│   │   ├── core.py              # Terrain generator, chunk mesher, block editing
│   │   ├── region.py            # Anvil region file parser
│   │   ├── run.py               # Headless CLI entry point & selftest
│   │   └── scene.py             # Cycles/Eevee camera, sun, materials
│   ├── minecraft_world.blend    # Pre-built Blender scene
│   └── minecraft_world.py       # Wrapper runner
├── web/
│   ├── css/
│   │   └── style.css            # Modern HUD, overlay, and drawer styles
│   ├── js/
│   │   ├── atlas.js             # Procedural 16x16 pixel-art texture generator
│   │   ├── audio.js             # Procedural Web Audio sound FX synthesizer
│   │   ├── main.js              # Game loop, input handling, HUD, localStorage
│   │   ├── random.js            # Python-compatible Mersenne Twister PRNG
│   │   ├── render.js            # Three.js chunk meshes, water waves, ghost box
│   │   └── world.js             # Terrain generation, block physics, fluid flow
│   ├── tests/
│   │   ├── browser.mjs          # Chrome Puppeteer end-to-end test
│   │   ├── controls.mjs         # Chrome controls and camera verification
│   │   └── world.test.mjs       # Node.js world logic test suite (23 tests)
│   ├── index.html               # Main entry page, HUD markup
│   ├── package.json             # NPM metadata and test scripts
│   └── README.md                # Web-specific quick reference
├── .gitignore                   # Comprehensive ignore rules
├── LICENSE                      # MIT License
├── README.md                    # Root public documentation (you are here)
└── vercel.json                  # Vercel static deployment config
```

---

## 📄 License

This project is open-source and available under the [MIT License](LICENSE).

Authored by **Mrinall Samal** ([@MrinallSamal-byte](https://github.com/MrinallSamal-byte)).
