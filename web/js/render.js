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
    this.mats = {
      solid: new THREE.MeshLambertMaterial({ map: tex, alphaTest: 0.5 }),
      prop: new THREE.MeshLambertMaterial({ map: tex, alphaTest: 0.5, side: THREE.DoubleSide }),
      lava: new THREE.MeshBasicMaterial({ map: tex }),
      waterShallow: new THREE.MeshLambertMaterial({ color: 0x2c93b5, transparent: true, opacity: 0.72, depthWrite: false }),
      waterDeep: new THREE.MeshLambertMaterial({ color: 0x0c4663, transparent: true, opacity: 0.82, depthWrite: false }),
    };

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0xbcd6f2, 70, 260);
    this.camera = new THREE.PerspectiveCamera(72, 1, 0.05, 1600);
    this.scene.add(this.camera);

    this.scene.add(this.makeSky());
    this.scene.add(this.makeSea());
    this.scene.add(new THREE.HemisphereLight(0xcfe4ff, 0x4a3d2c, 1.15));
    const sun = new THREE.DirectionalLight(0xfff1d6, 2.1);
    sun.position.set(-70, 110, 60);
    this.scene.add(sun);

    this.chunks = new Map();                       // "cx,cz" -> THREE.Group
    this.chunkGroup = new THREE.Group();
    this.scene.add(this.chunkGroup);
    this.held = null;
    this.heldTile = null;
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

  makeSea() {
    const geo = new THREE.PlaneGeometry(3000, 3000);
    geo.rotateX(-Math.PI / 2);
    const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: 0x0a2a44 }));
    mesh.position.set(48, -0.2, 48);
    return mesh;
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
            buf.quad([[x + 0.05, y + 0.92, z + 0.05], [x + 0.95, y + 0.92, z + 0.05], [x + 0.95, y + 0.92, z + 0.95], [x + 0.05, y + 0.92, z + 0.95]],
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

  // ----------------------------------------------------------------- camera and held block
  updateCamera(world) {
    const p = world.player;
    const eyeY = p.pos[1] + 1.62;
    this.camera.position.set(p.pos[0], eyeY, p.pos[2]);
    this.camera.rotation.order = "YXZ";
    this.camera.rotation.y = p.yaw + Math.PI;
    this.camera.rotation.x = p.pitch;
    this.camera.rotation.z = 0;
  }

  // block: the selected hotbar block; swing: player.swing (seconds left in the arm swing).
  updateHeld(block, swing) {
    if (this.heldTile !== block) {
      if (this.held) {
        this.camera.remove(this.held);
        this.held.geometry.dispose();
      }
      const buf = new Buf();
      for (const d of D6) this.addFace(buf, [-0.1, -0.1, -0.1], [0.2, 0.2, 0.2], d, faceTile(block, d));
      this.held = new THREE.Mesh(buf.geometry(), this.mats.solid);
      this.held.position.set(0.32, -0.3, -0.55);
      this.camera.add(this.held);
      this.heldTile = block;
    }
    if (this.held) {
      const arc = swing > 0 ? Math.sin((1 - swing / 0.3) * Math.PI) : 0;
      this.held.rotation.set(-arc * 1.1, -arc * 0.3, 0);
    }
  }

  resize(width, height) {
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }
}
