// three.js rendering: one group of meshes per chunk (solid blocks, shallow and deep water, lava,
// props), the sky, the sea, the sun and fog, the first-person camera and the held block.
// Minecraft coordinates map straight onto three.js: x, y = up, z.

import * as THREE from "three";
import { buildAtlas, faceTile, PROP_TILE } from "./atlas.js";
import { blockAt, LIQUID } from "./world.js";

const WATER_TOP = 0.889;
const D6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

// Corners of each unit-cube face, counter-clockwise seen from outside, with the outward normal.
const FACE = {
  "1,0,0": { n: [1, 0, 0], c: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]] },
  "-1,0,0": { n: [-1, 0, 0], c: [[0, 0, 1], [0, 1, 1], [0, 1, 0], [0, 0, 0]] },
  "0,1,0": { n: [0, 1, 0], c: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]] },
  "0,-1,0": { n: [0, -1, 0], c: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
  "0,0,1": { n: [0, 0, 1], c: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
  "0,0,-1": { n: [0, 0, -1], c: [[1, 0, 0], [0, 0, 0], [0, 1, 0], [1, 1, 0]] },
};

// Water height: a few travelling sine waves. The same function moves the vertices and gives the
// normals, so sunlight glints across the surface as it moves.
const WAVE_FN = `
float waveHeight(vec2 p, float t) {
  return 0.035 * sin(p.x * 0.9 + t * 1.6) * cos(p.y * 0.7 + t * 1.1)
       + 0.018 * sin(p.y * 1.7 - p.x * 0.4 - t * 2.3);
}
`;

// Water material: double-sided (so the surface is visible from underneath), and animated.
function waveMaterial(params, timeUniform) {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.12, metalness: 0, side: THREE.DoubleSide, ...params });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = timeUniform;
    shader.vertexShader = "uniform float uTime;\n" + WAVE_FN + shader.vertexShader
      .replace("#include <beginnormal_vertex>", `
        vec3 objectNormal = vec3(normal);
        float e = 0.25;
        float dx = waveHeight(vec2(position.x + e, position.z), uTime) - waveHeight(vec2(position.x - e, position.z), uTime);
        float dz = waveHeight(vec2(position.x, position.z + e), uTime) - waveHeight(vec2(position.x, position.z - e), uTime);
        objectNormal = normalize(vec3(-dx / (2.0 * e), 1.0, -dz / (2.0 * e)));
      `)
      .replace("#include <begin_vertex>", `
        vec3 transformed = vec3(position);
        transformed.y += waveHeight(position.xz, uTime);
      `);
  };
  mat.customProgramCacheKey = () => "mc-waves";
  return mat;
}

// A growable vertex buffer. Triangles only, so it is easy to read and cheap to rebuild.
class Buf {
  constructor() { this.p = []; this.n = []; this.uv = []; }
  quad(pos, normal, uvs) {
    for (const i of [0, 1, 2, 0, 2, 3]) {
      this.p.push(...pos[i]);
      this.n.push(...normal);
      this.uv.push(...uvs[i]);
    }
  }
  get empty() { return this.p.length === 0; }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(this.uv, 2));
    return g;
  }
}

export class WorldRenderer {
  constructor(canvas, atlasInfo = buildAtlas()) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.setClearColor(0xbcd6f2);

    this.atlas = atlasInfo;
    const tex = new THREE.CanvasTexture(atlasInfo.canvas);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.colorSpace = THREE.SRGBColorSpace;
    this.waveTime = { value: 0 };
    this.mats = {
      solid: new THREE.MeshLambertMaterial({ map: tex, alphaTest: 0.5 }),
      prop: new THREE.MeshLambertMaterial({ map: tex, alphaTest: 0.5, side: THREE.DoubleSide }),
      lava: new THREE.MeshBasicMaterial({ map: tex }),
      waterShallow: waveMaterial({ color: 0x2aa0c8, transparent: true, opacity: 0.8, depthWrite: false }, this.waveTime),
      waterDeep: waveMaterial({ color: 0x0b4664, transparent: true, opacity: 0.86, depthWrite: false }, this.waveTime),
    };

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0xbcd6f2, 70, 260);
    this.camera = new THREE.PerspectiveCamera(72, 1, 0.05, 1600);
    this.scene.add(this.camera);

    this.sky = this.makeSky();
    this.scene.add(this.sky);
    this.scene.add(this.makeSea());
    this.sun = this.makeSun();
    this.scene.add(this.sun);
    this.clouds = this.makeClouds();
    this.scene.add(this.clouds);
    this.scene.add(new THREE.HemisphereLight(0xcfe4ff, 0x4a3d2c, 1.15));
    const sun = new THREE.DirectionalLight(0xfff1d6, 2.1);
    sun.position.set(-70, 110, 60);
    this.scene.add(sun);

    this.chunks = new Map();                       // "cx,cz" -> THREE.Group
    this.chunkGroup = new THREE.Group();
    this.scene.add(this.chunkGroup);
    this.falling = new Map();                      // falling tree group (world.falling entry) -> THREE.Mesh
    this.fallingGroup = new THREE.Group();
    this.scene.add(this.fallingGroup);
    this.held = null;
    this.heldTile = null;

    this.placementGhost = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1.02, 1.02, 1.02)),
      new THREE.LineBasicMaterial({ color: 0x55ff66, transparent: true, opacity: 0.85 })
    );
    this.placementGhost.visible = false;
    this.scene.add(this.placementGhost);
  }

  updatePlacementPreview(hit, blockName, isValid = true) {
    if (!hit || !blockName || blockName === "hammer" || (hit.normal[0] === 0 && hit.normal[1] === 0 && hit.normal[2] === 0)) {
      this.placementGhost.visible = false;
      return;
    }
    const [x, y, z] = [hit.cell[0] + hit.normal[0], hit.cell[1] + hit.normal[1], hit.cell[2] + hit.normal[2]];
    if (x < 0 || x >= 96 || y < 0 || y >= 48 || z < 0 || z >= 96) {
      this.placementGhost.visible = false;
      return;
    }
    this.placementGhost.visible = true;
    this.placementGhost.position.set(x + 0.5, y + 0.5, z + 0.5);
    this.placementGhost.material.color.setHex(isValid ? 0x55ff66 : 0xff4444);
  }

  makeSky() {
    const geo = new THREE.SphereGeometry(1000, 32, 16);
    const top = new THREE.Color(0x5a92d6), horizon = new THREE.Color(0xd9e8f7);
    const colors = [];
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const t = Math.max(0, Math.min(1, pos.getY(i) / 1000));
      const c = horizon.clone().lerp(top, Math.pow(t, 0.6));
      colors.push(c.r, c.g, c.b);
    }
    geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    return new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false }));
  }

  // Near sea: a waving surface around the island. Far sea: a flat plane in the same colour,
  // so the edge of the waves cannot be seen.
  makeSea() {
    const group = new THREE.Group();
    const near = new THREE.PlaneGeometry(420, 420, 120, 120);
    near.rotateX(-Math.PI / 2);
    const wave = new THREE.Mesh(near, waveMaterial({ color: 0x1d6a92, roughness: 0.1 }, this.waveTime));
    wave.position.set(48, -0.2, 48);
    const far = new THREE.PlaneGeometry(3000, 3000);
    far.rotateX(-Math.PI / 2);
    const flat = new THREE.Mesh(far, new THREE.MeshLambertMaterial({ color: 0x1d6a92 }));
    flat.position.set(48, -0.4, 48);
    group.add(wave, flat);
    return group;
  }

  // A bright disc low on the sky, in the direction the sun light comes from.
  makeSun() {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 128;
    const g = canvas.getContext("2d");
    const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grad.addColorStop(0, "rgba(255,250,235,1)");
    grad.addColorStop(0.25, "rgba(255,244,210,0.9)");
    grad.addColorStop(1, "rgba(255,240,200,0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
    const tex = new THREE.CanvasTexture(canvas);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: false }));
    sprite.scale.set(90, 90, 1);
    sprite.position.set(-70, 110, 60).normalize().multiplyScalar(700);
    return sprite;
  }

  // Soft clouds made of boxes, drifting slowly across the sky. All the boxes are one instanced
  // mesh, so the clouds cost a single draw call.
  makeClouds() {
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.92, depthWrite: false });
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    this.cloudX0 = [];
    this.cloudBoxes = [];
    for (let i = 0; i < 46; i++) {
      const x0 = -220 + rnd() * 440, y = 62 + rnd() * 12, z = -120 + rnd() * 340;
      this.cloudX0.push(x0);
      const parts = 3 + Math.floor(rnd() * 3);
      for (let p = 0; p < parts; p++) {
        this.cloudBoxes.push({ cloud: i, x: p * 5 + rnd() * 2, y: y + rnd() * 0.8, z: z + rnd() * 3,
          sx: 6 + rnd() * 6, sy: 2, sz: 4 + rnd() * 4 });
      }
    }
    this.clouds = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat, this.cloudBoxes.length);
    this.clouds.frustumCulled = false;                 // instances move every frame
    return this.clouds;
  }

  updateClouds(t) {
    const m = new THREE.Matrix4(), pos = new THREE.Vector3(), scl = new THREE.Vector3();
    const q = new THREE.Quaternion();
    const xs = this.cloudX0.map((x0) => ((x0 + t * 1.5 + 220) % 440 + 440) % 440 - 220);
    this.cloudBoxes.forEach((b, i) => {
      pos.set(xs[b.cloud] + b.x, b.y, b.z);
      scl.set(b.sx, b.sy, b.sz);
      this.clouds.setMatrixAt(i, m.compose(pos, q, scl));
    });
    this.clouds.instanceMatrix.needsUpdate = true;
  }

  // ----------------------------------------------------------------- geometry
  tileUV(tileName, fu, fv) {
    const t = this.atlas.tiles[tileName] ?? this.atlas.tiles.stone;
    const n = 16;
    return [t.col / n + fu / n, 1 - (t.row + 1) / n + fv / n];
  }

  addFace(buf, min, size, dir, tileName) {
    const f = FACE[dir.join(",")];
    const pos = f.c.map(([a, b, c]) => [min[0] + a * size[0], min[1] + b * size[1], min[2] + c * size[2]]);
    const uvs = f.c.map(([a, b, c]) => {
      const [fu, fv] = dir[0] ? [c, b] : dir[1] ? [a, c] : [a, b];
      return this.tileUV(tileName, fu, fv);
    });
    buf.quad(pos, f.n, uvs);
  }

  addBox(buf, min, size, tileName) {
    for (const d of D6) this.addFace(buf, min, size, d, tileName);
  }

  // Two crossed vertical planes, the usual way to draw plants.
  addCross(buf, cx, y, cz, halfW, h, tileName) {
    for (const a of [0, Math.PI / 2]) {
      const dx = Math.cos(a) * halfW, dz = Math.sin(a) * halfW;
      const pos = [[cx - dx, y, cz - dz], [cx + dx, y, cz + dz], [cx + dx, y + h, cz + dz], [cx - dx, y + h, cz - dz]];
      // Horizontal, tilted up a little: back faces stay lit instead of falling into the dark ground light.
      const n = [-Math.sin(a) * 0.8, 0.6, Math.cos(a) * 0.8];
      buf.quad(pos, n, [this.tileUV(tileName, 0, 0), this.tileUV(tileName, 1, 0),
        this.tileUV(tileName, 1, 1), this.tileUV(tileName, 0, 1)]);
    }
  }

  addPyramid(buf, cx, y0, cz, halfW, h, tileName, flip) {
    const apex = [cx, flip ? y0 : y0 + h, cz];
    const base = flip ? y0 + h : y0;
    const b = [[cx - halfW, base, cz - halfW], [cx + halfW, base, cz - halfW], [cx + halfW, base, cz + halfW], [cx - halfW, base, cz + halfW]];
    for (let i = 0; i < 4; i++) {
      const p = b[i], q = b[(i + 1) % 4];
      const e1 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], e2 = [apex[0] - p[0], apex[1] - p[1], apex[2] - p[2]];
      let n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      const mid = [(p[0] + q[0]) / 2 - cx, (p[1] + q[1]) / 2 - (y0 + h / 2), (p[2] + q[2]) / 2 - cz];
      if (n[0] * mid[0] + n[1] * mid[1] + n[2] * mid[2] < 0) n = n.map((v) => -v);   // outward
      const len = Math.hypot(...n) || 1;
      buf.quad([p, q, apex, apex], n.map((v) => v / len), [this.tileUV(tileName, 0, 0), this.tileUV(tileName, 1, 0),
        this.tileUV(tileName, 0.5, 1), this.tileUV(tileName, 0.5, 1)]);
    }
  }

  // Props for one chunk, as triangles in the prop buffer.
  addProps(buf, world, cx, cz) {
    const cs = world.cfg.chunk;
    const inChunk = (p) => Math.floor(p[0] / cs) === cx && Math.floor(p[2] / cs) === cz;
    for (const [kind, anchors] of Object.entries(world.props)) {
      for (const a of anchors) {
        if (!inChunk(a)) continue;
        const [x, y, z] = a;
        const seed = Math.imul(x * 73856093 ^ z * 19349663 ^ y * 83492791, 2654435761) >>> 0;
        const jx = ((seed & 255) / 255 - 0.5) * 0.5, jz = (((seed >>> 8) & 255) / 255 - 0.5) * 0.5;
        const cxp = x + 0.5 + jx, czp = z + 0.5 + jz;
        const s = 0.85 + (((seed >>> 16) & 255) / 255) * 0.3;
        switch (kind) {
          case "tall_grass": this.addCross(buf, cxp, y, czp, 0.5 * s, 0.85 * s, PROP_TILE.tall_grass); break;
          case "flower_yellow": case "flower_red": case "flower_blue":
            this.addCross(buf, cxp, y, czp, 0.35, 0.55, PROP_TILE[kind]); break;
          case "mushroom_red": case "mushroom_brown":
            this.addCross(buf, cxp, y, czp, 0.25, 0.4, PROP_TILE[kind]); break;
          case "dead_bush": this.addCross(buf, cxp, y, czp, 0.4, 0.45, PROP_TILE.dead_bush); break;
          case "sugar_cane": this.addCross(buf, cxp, y, czp, 0.3, 2.6 * s, PROP_TILE.sugar_cane); break;
          case "lily_pad":
            buf.quad([[x + 0.05, y + 0.98, z + 0.05], [x + 0.95, y + 0.98, z + 0.05], [x + 0.95, y + 0.98, z + 0.95], [x + 0.05, y + 0.98, z + 0.95]],
              [0, 1, 0], [this.tileUV(PROP_TILE.lily_pad, 0, 0), this.tileUV(PROP_TILE.lily_pad, 1, 0),
                this.tileUV(PROP_TILE.lily_pad, 1, 1), this.tileUV(PROP_TILE.lily_pad, 0, 1)]);
            break;
          case "cactus": this.addBox(buf, [cxp - 0.22, y, czp - 0.22], [0.44, 2.5 * s, 0.44], PROP_TILE.cactus); break;
          case "boulder": this.addBox(buf, [cxp - 0.4 * s, y - 0.2, czp - 0.4 * s], [0.8 * s, 0.7 * s, 0.8 * s], "stone"); break;
          case "stalactite": this.addPyramid(buf, cxp, y - 1.4, czp, 0.28, 1.4, "stone", true); break;
          case "stalagmite": this.addPyramid(buf, cxp, y, czp, 0.28, 1.4, "stone", false); break;
          case "torch":
            this.addBox(buf, [cxp - 0.0625, y, czp - 0.0625], [0.125, 0.625, 0.125], PROP_TILE.torch_stick);
            this.addBox(buf, [cxp - 0.07, y + 0.6, czp - 0.07], [0.14, 0.14, 0.14], PROP_TILE.torch_flame);
            break;
          default: break;
        }
      }
    }
  }

  // Meshes for one chunk. Returns a Group, or null when the chunk is empty.
  buildChunk(world, cx, cz) {
    const cs = world.cfg.chunk, sy = world.cfg.sizeY, sea = world.cfg.seaLevel;
    const solid = new Buf(), shallow = new Buf(), deep = new Buf(), lava = new Buf(), props = new Buf();
    for (let x = cx * cs; x < Math.min(cx * cs + cs, world.cfg.sizeX); x++) {
      for (let z = cz * cs; z < Math.min(cz * cs + cs, world.cfg.sizeZ); z++) {
        const surface = world.cols.get(x * 1000 + z)?.[0] ?? 0;
        for (let y = 0; y < sy; y++) {
          const b = blockAt(world, x, y, z);
          if (b === undefined) continue;
          if (LIQUID.has(b)) {
            const bucket = b === "lava" ? lava : (sea - surface > 2 ? deep : shallow);
            for (const d of D6) {
              if (d[1] === -1) continue;
              if (blockAt(world, x + d[0], y + d[1], z + d[2]) === undefined) {
                this.addFace(bucket, [x, y, z], [1, WATER_TOP, 1], d, b);
              }
            }
            continue;
          }
          for (const d of D6) {
            const nb = blockAt(world, x + d[0], y + d[1], z + d[2]);
            if (nb === undefined || LIQUID.has(nb)) this.addFace(solid, [x, y, z], [1, 1, 1], d, faceTile(b, d));
          }
        }
      }
    }
    this.addProps(props, world, cx, cz);

    const group = new THREE.Group();
    const add = (buf, mat) => {
      if (buf.empty) return;
      const mesh = new THREE.Mesh(buf.geometry(), mat);
      group.add(mesh);
    };
    add(solid, this.mats.solid);
    add(props, this.mats.prop);
    add(lava, this.mats.lava);
    add(shallow, this.mats.waterShallow);
    add(deep, this.mats.waterDeep);
    return group.children.length ? group : null;
  }

  setChunk(world, cx, cz) {
    const key = `${cx},${cz}`;
    const old = this.chunks.get(key);
    if (old) {
      this.chunkGroup.remove(old);
      old.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
      this.chunks.delete(key);
    }
    const group = this.buildChunk(world, cx, cz);
    if (group) {
      this.chunkGroup.add(group);
      this.chunks.set(key, group);
    }
  }

  buildAll(world) {
    const cs = world.cfg.chunk;
    for (let cx = 0; cx < Math.ceil(world.cfg.sizeX / cs); cx++) {
      for (let cz = 0; cz < Math.ceil(world.cfg.sizeZ / cs); cz++) this.setChunk(world, cx, cz);
    }
  }

  // Falling tree groups: one object per group. A toppling group turns about its pivot; a dropping
  // group moves down by how far it has fallen. The object is removed once it leaves world.falling.
  updateFalling(world) {
    for (const [f, obj] of this.falling) {
      if (world.falling.includes(f)) continue;
      this.fallingGroup.remove(obj);
      obj.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
      this.falling.delete(f);
    }
    for (const f of world.falling) {
      let obj = this.falling.get(f);
      if (!obj) {
        const buf = new Buf();
        for (const [x, y, z, name] of f.cells) {
          for (const d of D6) this.addFace(buf, [x, y, z], [1, 1, 1], d, faceTile(name, d));
        }
        // The geometry stays in world coordinates; a toppling group is offset so that its pivot is the origin.
        const mesh = new THREE.Mesh(buf.geometry(), this.mats.solid);
        obj = new THREE.Group();
        if (f.pivot) {
          obj.position.set(f.pivot[0], f.pivot[1], f.pivot[2]);
          mesh.position.set(-f.pivot[0], -f.pivot[1], -f.pivot[2]);
        }
        obj.add(mesh);
        this.fallingGroup.add(obj);
        this.falling.set(f, obj);
      }
      if (f.pivot) {
        // Turning about (dz, 0, -dx) moves the top of the group toward the fall direction (dx, 0, dz).
        obj.quaternion.setFromAxisAngle(new THREE.Vector3(f.dir[2], 0, -f.dir[0]), f.angle);
      } else {
        obj.position.y = -f.fall;
      }
    }
  }

  // ----------------------------------------------------------------- camera and held block
  updateCamera(world) {
    const p = world.player;
    const eyeY = p.pos[1] + 1.62;
    this.camera.position.set(p.pos[0], eyeY, p.pos[2]);
    this.camera.rotation.order = "YXZ";
    this.camera.rotation.y = p.yaw + Math.PI;
    this.camera.rotation.x = p.pitch;
    this.camera.rotation.z = 0;
    const underwater = blockAt(world, Math.floor(p.pos[0]), Math.floor(eyeY), Math.floor(p.pos[2])) === "water";
    this.setUnderwater(underwater);
    return underwater;
  }

  // Under the water: a blue haze with short visibility, and no sky or sun overhead.
  setUnderwater(on) {
    if (on === this.underwater) return;
    this.underwater = on;
    const fog = this.scene.fog;
    const colour = on ? 0x0c4a68 : 0xbcd6f2;
    fog.color.set(colour);
    fog.near = on ? 0.5 : 70;
    fog.far = on ? 22 : 260;
    this.renderer.setClearColor(colour);
    this.sky.visible = !on;
    this.sun.visible = !on;
  }

  // block: the selected hotbar block; swing: player.swing (seconds left in the arm swing).
  updateHeld(block, swing) {
    if (this.heldTile !== block) {
      if (this.held) {
        this.camera.remove(this.held);
        this.held.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
      }
      if (block === "hammer") {
        const group = new THREE.Group();
        const handleGeo = new THREE.BoxGeometry(0.04, 0.34, 0.04);
        const handleMat = new THREE.MeshLambertMaterial({ color: 0x7c5226 });
        const handleMesh = new THREE.Mesh(handleGeo, handleMat);
        handleMesh.position.set(0, 0, 0);

        const headGeo = new THREE.BoxGeometry(0.12, 0.09, 0.16);
        const headMat = new THREE.MeshLambertMaterial({ color: 0xb4bac4 });
        const headMesh = new THREE.Mesh(headGeo, headMat);
        headMesh.position.set(0, 0.14, 0);

        group.add(handleMesh, headMesh);
        group.position.set(0.34, -0.32, -0.52);
        group.rotation.set(-0.2, 0.2, 0.4);
        this.held = group;
        this.camera.add(this.held);
        this.heldTile = block;
      } else {
        const buf = new Buf();
        for (const d of D6) this.addFace(buf, [-0.1, -0.1, -0.1], [0.2, 0.2, 0.2], d, faceTile(block, d));
        this.held = new THREE.Mesh(buf.geometry(), this.mats.solid);
        this.held.position.set(0.32, -0.3, -0.55);
        this.camera.add(this.held);
        this.heldTile = block;
      }
    }
    if (this.held) {
      const arc = swing > 0 ? Math.sin((1 - swing / 0.3) * Math.PI) : 0;
      if (block === "hammer") {
        this.held.rotation.set(-0.2 - arc * 1.4, 0.2, 0.4 - arc * 0.4);
      } else {
        this.held.rotation.set(-arc * 1.1, -arc * 0.3, 0);
      }
    }
  }

  resize(width, height) {
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  render() {
    const t = performance.now() / 1000;
    this.waveTime.value = t;
    this.updateClouds(t);
    this.renderer.render(this.scene, this.camera);
  }
}
