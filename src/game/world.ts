import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { clamp, fbm, getTextures, lerp, ridged, rng, smooth, vnoise } from './noise';
import { HALF_W, HeightField, SHOULDER, STEP, Track, wetnessAt } from './track';
import {
  SUN_DIR, canvasTexture, emissiveMat, glow, mountainMaterial, roadMaterial, rockMaterial,
  shared, snowMaterial, terrainMaterial, weatheredMaterial,
} from './materials';

export const EVEREST = new THREE.Vector3(-330, 1980, -4300);
export interface Collider { x: number; z: number; r: number }
export interface Gate { s: number; lamps: THREE.Mesh[]; passed: boolean }

export class World {
  group = new THREE.Group();
  track = new Track();
  hf = new HeightField();
  sky!: THREE.Mesh;
  road = new THREE.Group();
  colliders: Collider[] = [];
  gates: Gate[] = [];
  snowbank: { from: number; to: number; side: number }[] = [];
  /** Small detail meshes: distance culled and skipped in road reflections. */
  detail: { mesh: THREE.InstancedMesh; range: number }[] = [];

  async build(progress: (p: number, msg: string) => Promise<void>) {
    const t = this.track;
    await progress(0.08, 'Sculpting the Himalaya');
    for (let j = 0; j < this.hf.nz; j += 60) {
      this.hf.fill(t, j, Math.min(this.hf.nz, j + 60));
      await progress(0.08 + 0.34 * (j / this.hf.nz), 'Sculpting the Himalaya');
    }
    this.buildTerrain();
    await progress(0.5, 'Paving switchbacks');
    this.buildRoad();
    this.buildBarriers();
    this.buildSnowbanks();
    await progress(0.62, 'Scattering rocks and pines');
    this.buildNature();
    await progress(0.72, 'Hanging prayer flags');
    this.buildProps();
    this.buildSummit();
    await progress(0.8, 'Raising Mount Everest');
    this.buildEverest();
    await progress(0.9, 'Painting the sky');
    this.buildRanges();
    this.buildSky();
    this.group.add(this.road);
  }

  private bake(x: number, y: number, z: number, height: (x: number, z: number) => number, step: number, steps: number) {
    let vis = 1;
    const hl = Math.hypot(SUN_DIR.x, SUN_DIR.z);
    const dx = SUN_DIR.x / hl, dz = SUN_DIR.z / hl, slope = SUN_DIR.y / hl;
    let d = step;
    for (let i = 0; i < steps; i++) {
      const clear = y + 0.6 + d * slope - height(x + dx * d, z + dz * d);
      vis = Math.min(vis, clamp(0.5 + clear / (d * 0.07), 0, 1));
      if (vis <= 0) break;
      d += step * (1 + i * 0.22);
    }
    return vis;
  }

  private buildTerrain() {
    const hf = this.hf;
    const mat = terrainMaterial();
    const CH = 48;
    const h = (i: number, j: number) => hf.h[clamp(j, 0, hf.nz - 1) * hf.nx + clamp(i, 0, hf.nx - 1)];
    const get = (x: number, z: number) => hf.get(x, z);
    for (let cj = 0; cj < hf.nz - 1; cj += CH)
      for (let ci = 0; ci < hf.nx - 1; ci += CH) {
        const w = Math.min(CH, hf.nx - 1 - ci) + 1, d = Math.min(CH, hf.nz - 1 - cj) + 1;
        const pos = new Float32Array(w * d * 3), nor = new Float32Array(w * d * 3), bake = new Float32Array(w * d * 2);
        const idx: number[] = [];
        for (let b = 0; b < d; b++)
          for (let a = 0; a < w; a++) {
            const i = ci + a, j = cj + b, k = b * w + a;
            const x = hf.x0 + i * hf.cell, z = hf.z0 + j * hf.cell, y = h(i, j);
            pos.set([x, y, z], k * 3);
            const n = new THREE.Vector3(h(i - 1, j) - h(i + 1, j), 2 * hf.cell, h(i, j - 1) - h(i, j + 1)).normalize();
            nor.set([n.x, n.y, n.z], k * 3);
            const c1 = (h(i - 2, j) + h(i + 2, j) + h(i, j - 2) + h(i, j + 2)) / 4 - y;
            const c2 = (h(i - 6, j) + h(i + 6, j) + h(i, j - 6) + h(i, j + 6)) / 4 - y;
            const ao = clamp(1 - Math.max(0, c1) * 0.2 - Math.max(0, c2) * 0.05, 0.35, 1);
            bake.set([this.bake(x, y, z, get, 5, 26), ao], k * 2);
            if (a < w - 1 && b < d - 1) idx.push(k, k + w, k + 1, k + 1, k + w, k + w + 1);
          }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
        g.setAttribute('aBake', new THREE.BufferAttribute(bake, 2));
        g.setIndex(idx);
        const m = new THREE.Mesh(g, mat);
        m.receiveShadow = m.castShadow = true;
        this.group.add(m);
      }
  }

  private buildRoad() {
    const t = this.track;
    const mat = roadMaterial();
    const E = HALF_W + SHOULDER;
    const lats = [-E - 1.6, -E];
    for (let l = -HALF_W; l < HALF_W - 0.01; l += HALF_W / 7) lats.push(l);
    lats.push(HALF_W, E, E + 1.6);
    const sunCache = t.samples.map((s) => this.bake(s.x, s.y + 1.8, s.z, (x, z) => this.hf.get(x, z), 7, 22));
    const n = t.samples.length;
    const CH = 60;
    const p = new THREE.Vector3();
    for (let c = 0; c < n - 1; c += CH) {
      const end = Math.min(n - 1, c + CH);
      const pos: number[] = [], road: number[] = [], bake: number[] = [], idx: number[] = [];
      const sub = 2;
      const rows = (end - c) * sub + 1;
      for (let r = 0; r < rows; r++) {
        const s = (c + r / sub) * STEP;
        lats.forEach((lat, j) => {
          const skirt = j === 0 || j === lats.length - 1;
          const crown = Math.abs(lat) < HALF_W ? 0.04 * (1 - (lat / HALF_W) ** 2) : 0;
          t.point(s, lat, skirt ? -1.3 : crown, p);
          pos.push(p.x, p.y, p.z);
          const w = wetnessAt(s, lat);
          road.push(s, lat, w.wet, w.puddle);
          const ao = Math.abs(lat) > HALF_W + 1 ? 0.75 : 1;
          bake.push(sunCache[Math.min(n - 1, Math.round(s / STEP))], ao);
          if (r < rows - 1 && j < lats.length - 1) {
            const a = r * lats.length + j, b = a + lats.length;
            idx.push(a, a + 1, b, a + 1, b + 1, b);
          }
        });
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('aRoad', new THREE.Float32BufferAttribute(road, 4));
      g.setAttribute('aBake', new THREE.Float32BufferAttribute(bake, 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      const m = new THREE.Mesh(g, mat);
      m.receiveShadow = true;
      this.road.add(m);
    }
  }

  /** Extrude a 2D cross-section (lat offset, height) along a stretch of road. */
  private extrude(i0: number, i1: number, profile: (s: number) => [number, number][], mat: THREE.Material) {
    const t = this.track;
    const pos: number[] = [], idx: number[] = [];
    const p = new THREE.Vector3();
    let cols = 0;
    for (let i = i0; i <= i1; i++) {
      const s = t.samples[i].s;
      const pr = profile(s);
      cols = pr.length;
      for (const [lat, up] of pr) {
        t.point(s, lat, up, p);
        pos.push(p.x, p.y, p.z);
      }
      if (i < i1)
        for (let j = 0; j < cols - 1; j++) {
          const a = (i - i0) * cols + j, b = a + cols;
          idx.push(a, a + 1, b, a + 1, b + 1, b);
        }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, mat);
    m.castShadow = m.receiveShadow = true;
    this.group.add(m);
    return m;
  }

  private runs(test: (i: number) => boolean, chunk = 40) {
    const out: [number, number][] = [];
    let start = -1;
    const n = this.track.samples.length;
    for (let i = 0; i < n; i++) {
      const on = test(i);
      if (on && start < 0) start = i;
      if (start >= 0 && (!on || i === n - 1 || i - start >= chunk)) {
        if (i - start > 3) out.push([start, i]);
        start = on && i - start >= chunk ? i : -1;
      }
    }
    return out;
  }

  private instanced(
    geo: THREE.BufferGeometry, mat: THREE.Material,
    items: { m: THREE.Matrix4; c?: THREE.Color }[], cast = true, cell = 160, range = 0,
  ) {
    const cells = new Map<string, typeof items>();
    const v = new THREE.Vector3();
    for (const it of items) {
      v.setFromMatrixPosition(it.m);
      const k = `${Math.floor(v.x / cell)},${Math.floor(v.z / cell)}`;
      if (!cells.has(k)) cells.set(k, []);
      cells.get(k)!.push(it);
    }
    for (const list of cells.values()) {
      const im = new THREE.InstancedMesh(geo, mat, list.length);
      list.forEach((it, i) => {
        im.setMatrixAt(i, it.m);
        if (it.c) im.setColorAt(i, it.c);
      });
      im.castShadow = cast;
      im.receiveShadow = true;
      im.computeBoundingSphere();
      this.group.add(im);
      if (range) this.detail.push({ mesh: im, range });
    }
  }

  cull(eye: THREE.Vector3, scale: number) {
    for (const d of this.detail) {
      const s = d.mesh.boundingSphere!;
      d.mesh.visible = s.center.distanceTo(eye) - s.radius < d.range * scale;
    }
  }

  private matrix(x: number, y: number, z: number, ry: number, sx: number, sy = sx, sz = sx, tilt = 0) {
    return new THREE.Matrix4().compose(
      new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(tilt, ry, tilt * 0.6, 'YXZ')),
      new THREE.Vector3(sx, sy, sz));
  }

  private buildBarriers() {
    const t = this.track;
    const railMat = weatheredMaterial(0x9aa0a4, 0.42, 0.75, 0.7);
    const postMat = weatheredMaterial(0x55585c, 0.6, 0.6, 0.9);
    const reflMat = emissiveMat(0xff5a1c, 0.8);
    const posts: { m: THREE.Matrix4 }[] = [];
    const L = HALF_W + 1.0;
    for (const side of [-1, 1]) {
      for (const [a, b] of this.runs((i) => (side < 0 ? t.samples[i].barL : t.samples[i].barR))) {
        const o = side * L;
        // corrugated W-beam
        this.extrude(a, b, () => [
          [o, 0.42], [o - side * 0.09, 0.5], [o, 0.6], [o - side * 0.09, 0.7], [o, 0.8],
        ], railMat);
        for (let i = a; i <= b; i += 2) {
          const s = t.samples[i];
          const p = t.point(s.s, o + side * 0.09);
          posts.push({ m: this.matrix(p.x, p.y + 0.4, p.z, Math.atan2(s.tx, s.tz), 1) });
        }
      }
    }
    this.instanced(new THREE.BoxGeometry(0.11, 0.95, 0.14), postMat, posts);
    // wooden roadside markers with reflectors
    const wood: { m: THREE.Matrix4 }[] = [];
    const dots: { m: THREE.Matrix4 }[] = [];
    for (let i = 6; i < t.samples.length - 6; i += 9) {
      const s = t.samples[i];
      for (const side of [-1, 1]) {
        if (side < 0 ? s.barL : s.barR) continue;
        const p = t.point(s.s, side * (HALF_W + 1.25));
        const ry = Math.atan2(s.tx, s.tz);
        wood.push({ m: this.matrix(p.x, p.y + 0.45, p.z, ry, 1) });
        dots.push({ m: this.matrix(p.x, p.y + 0.82, p.z, ry, 1) });
      }
    }
    this.instanced(new THREE.CylinderGeometry(0.07, 0.09, 1, 8), weatheredMaterial(0x6a4a30, 0.9, 0, 0.2), wood);
    this.instanced(new THREE.BoxGeometry(0.17, 0.1, 0.17), reflMat, dots, false);
  }

  private buildSnowbanks() {
    const t = this.track;
    const mat = snowMaterial();
    const L = t.length;
    for (const side of [-1, 1]) {
      const on = (i: number) => {
        const s = t.samples[i];
        const barred = side < 0 ? s.barL : s.barR;
        return !barred && s.s > L * 0.46 && s.s < L - 30 && fbm(s.s * 0.012, side * 5, 3, 7) > 0.47;
      };
      for (const [a, b] of this.runs(on, 45)) {
        const s0 = t.samples[a].s, s1 = t.samples[b].s;
        this.snowbank.push({ from: s0, to: s1, side });
        this.extrude(a, b, (s) => {
          const taper = smooth(s0, s0 + 9, s) * (1 - smooth(s1 - 9, s1, s));
          const h = (0.45 + fbm(s * 0.09, side, 3) * 1.25) * taper;
          const pts: [number, number][] = [];
          for (let j = 0; j <= 10; j++) {
            const u = j / 10;
            const lat = side * (HALF_W + 0.75 + u * 3.1);
            const bump = (vnoise(s * 0.55, j * 1.7, 4) - 0.5) * 0.28 * taper * Math.sin(u * Math.PI);
            pts.push([lat, Math.pow(Math.sin(Math.min(1, u * 1.15) * Math.PI * 0.82), 0.7) * h + bump - 0.06]);
          }
          return side > 0 ? pts : pts.reverse();
        }, mat);
      }
    }
  }

  private rockGeo(seed: number, detail: number) {
    let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, detail);
    g.deleteAttribute('uv');
    g.deleteAttribute('normal');
    g = mergeVertices(g);
    const p = g.attributes.position as THREE.BufferAttribute;
    const col = new Float32Array(p.count * 3);
    const r = rng(seed);
    const planes = Array.from({ length: 7 }, () => ({
      n: new THREE.Vector3(r() - 0.5, r() - 0.5, r() - 0.5).normalize(), d: 0.62 + r() * 0.3,
    }));
    const v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      v.multiplyScalar(0.8 + ridged(v.x * 1.6 + v.y, v.z * 1.6 - v.y * 0.7, 4, seed) * 0.55);
      for (const pl of planes) {
        const over = v.dot(pl.n) - pl.d;
        if (over > 0) v.addScaledVector(pl.n, -over * 0.9);
      }
      v.y *= 0.72;
      if (v.y < -0.3) v.y = -0.3 + (v.y + 0.3) * 0.25;
      p.setXYZ(i, v.x, v.y, v.z);
      const ao = 0.32 + 0.68 * smooth(-0.35, 0.25, v.y);
      col.set([ao, ao, ao], i * 3);
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.computeVertexNormals();
    return g;
  }

  private pineGeo() {
    const parts: THREE.BufferGeometry[] = [];
    const r = rng(5);
    const paint = (g: THREE.BufferGeometry, fn: (y: number, rad: number) => THREE.Color) => {
      const p = g.attributes.position;
      const c = new Float32Array(p.count * 3);
      for (let i = 0; i < p.count; i++) {
        const col = fn(p.getY(i), Math.hypot(p.getX(i), p.getZ(i)));
        c.set([col.r, col.g, col.b], i * 3);
      }
      g.setAttribute('color', new THREE.BufferAttribute(c, 3));
      g.deleteAttribute('uv');
      return g.index ? g.toNonIndexed() : g;
    };
    const bark = new THREE.Color(0x3a2618);
    parts.push(paint(new THREE.CylinderGeometry(0.09, 0.24, 3, 7).translate(0, 1.3, 0), () => bark));
    const inner = new THREE.Color(0x0b1a0d), outer = new THREE.Color(0x2c4522);
    const tiers = 10;
    for (let i = 0; i < tiers; i++) {
      const u = i / tiers;
      const rad = 1.9 * (1 - u * 0.82) * (0.85 + r() * 0.3);
      const g = new THREE.ConeGeometry(rad, 1.25 - u * 0.4, 14, 2, true);
      const p = g.attributes.position;
      for (let k = 0; k < p.count; k++) {
        const x = p.getX(k), y = p.getY(k), z = p.getZ(k);
        const edge = Math.hypot(x, z) / rad;
        const j = 1 + (vnoise(Math.atan2(z, x) * 5 + i * 9, y * 3, 3) - 0.5) * 0.85 * edge;
        p.setXYZ(k, x * j, y - edge * edge * 0.22 * r(), z * j);
      }
      g.computeVertexNormals();
      g.rotateY(r() * 6);
      g.translate(0, 1.55 + u * 4.6, 0);
      parts.push(paint(g, (_y, d) => inner.clone().lerp(outer, clamp(d / rad, 0, 1))));
    }
    return mergeGeometries(parts);
  }

  private leafClump(n: number, leaf: number, base: number, tip: number, blades: boolean) {
    const r = rng(n);
    const pos: number[] = [], nor: number[] = [], col: number[] = [];
    const a = new THREE.Color(base), b = new THREE.Color(tip);
    for (let i = 0; i < n; i++) {
      const th = r() * Math.PI * 2;
      if (blades) {
        const rad = r() * 0.45, x = Math.cos(th) * rad, z = Math.sin(th) * rad;
        const h = 0.3 + r() * 0.5, w = leaf, lx = (r() - 0.5) * 0.4 + x * 0.6, lz = (r() - 0.5) * 0.4 + z * 0.6;
        pos.push(x - w, 0, z, x + w, 0, z, x + lx, h, z + lz);
        col.push(a.r, a.g, a.b, a.r, a.g, a.b, b.r, b.g, b.b);
        for (let k = 0; k < 3; k++) nor.push(0, 1, 0);
      } else {
        const u = r(), ph = Math.acos(1 - u * 1.2), rad = 0.55 + r() * 0.45;
        const c = new THREE.Vector3(Math.sin(ph) * Math.cos(th), Math.cos(ph) * 0.75 + 0.2, Math.sin(ph) * Math.sin(th)).multiplyScalar(rad);
        const n3 = c.clone().setY(c.y + 0.3).normalize();
        const col2 = a.clone().lerp(b, clamp(c.y + r() * 0.3, 0, 1));
        for (let k = 0; k < 3; k++) {
          pos.push(c.x + (r() - 0.5) * leaf, c.y + (r() - 0.5) * leaf, c.z + (r() - 0.5) * leaf);
          nor.push(n3.x, n3.y, n3.z);
          col.push(col2.r, col2.g, col2.b);
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    return g;
  }

  private buildNature() {
    const t = this.track, hf = this.hf;
    const r = rng(42);
    const rockMat = rockMaterial(0x74665a, true);
    rockMat.vertexColors = true;
    const variants = [this.rockGeo(1, 3), this.rockGeo(2, 3), this.rockGeo(3, 3), this.rockGeo(4, 2)];
    const rocks: { m: THREE.Matrix4 }[][] = variants.map(() => []);
    const pebbles: { m: THREE.Matrix4 }[] = [];
    const addRock = (x: number, z: number, s: number, sink = 0.15) => {
      const v = Math.floor(r() * variants.length);
      rocks[v].push({ m: this.matrix(x, hf.get(x, z) + s * (0.22 - sink), z, r() * 6.28, s, s * (0.7 + r() * 0.6), s, (r() - 0.5) * 0.3) });
    };
    // roadside rocks and boulders
    const p = new THREE.Vector3();
    for (let s = 20; s < t.length - 25; s += 3.2) {
      const side = r() > 0.5 ? 1 : -1;
      const sm = t.sampleAt(s);
      const barred = side < 0 ? sm.barL : sm.barR;
      if (r() < 0.55) {
        t.point(s, side * (HALF_W + 1.0 + r() * 0.8), 0, p);
        pebbles.push({ m: this.matrix(p.x, p.y + 0.03, p.z, r() * 6, 0.07 + r() * 0.2) });
      }
      if (r() < 0.3) {
        const size = 0.45 + r() * r() * 1.9;
        const lat = side * (HALF_W + (barred ? 2.2 : 1.5) + size * 0.8 + r() * 4);
        t.point(s, lat, 0, p);
        if (t.roadDistance(p.x, p.z) < HALF_W + 0.9 + size * 0.7) continue;
        if (Math.abs(hf.get(p.x, p.z) - p.y) > 5) continue;
        addRock(p.x, p.z, size);
        if (size > 0.7) this.colliders.push({ x: p.x, z: p.z, r: size * 0.8 });
      }
    }
    // scattered rocks and cliff outcrops
    for (let i = 0; i < 9000; i++) {
      const x = -520 + r() * 1040, z = -1350 + r() * 1800;
      const d = t.roadDistance(x, z);
      if (d < 13) continue;
      const slope = Math.abs(hf.get(x + 3, z) - hf.get(x - 3, z)) + Math.abs(hf.get(x, z + 3) - hf.get(x, z - 3));
      if (slope > 4 && r() < 0.5) addRock(x, z, 2 + r() * r() * 7, 0.3);
      else if (r() < 0.35) addRock(x, z, 0.4 + r() * r() * 2.6);
    }
    variants.forEach((g, i) => this.instanced(g, rockMat, rocks[i]));
    const pebbleGeo = this.rockGeo(9, 1);
    this.instanced(pebbleGeo, rockMat, pebbles, false, 110, 160);

    const plantMat = weatheredMaterial(0xffffff, 0.92, 0, 0);
    plantMat.vertexColors = true;
    const pines: { m: THREE.Matrix4; c: THREE.Color }[] = [];
    for (let i = 0; i < 14000 && pines.length < 1500; i++) {
      const x = -470 + r() * 940, z = -900 + r() * 1400;
      const y = hf.get(x, z);
      if (fbm(x * 0.013, z * 0.013, 3, 55) < 0.53 || y > 175 + r() * 40 || y < -90) continue;
      if (t.roadDistance(x, z) < 12) continue;
      if (Math.abs(hf.get(x + 3, z) - hf.get(x - 3, z)) > 5.5) continue;
      const sc = 0.6 + r() * 0.9;
      const snow = smooth(100, 210, y);
      pines.push({ m: this.matrix(x, y - 0.2, z, r() * 6, sc, sc * (0.8 + r() * 0.5), sc), c: new THREE.Color(1, 1, 1).lerp(new THREE.Color(2.6, 2.7, 3.2), snow * 0.6 * r()) });
    }
    this.instanced(this.pineGeo(), plantMat, pines);

    const shrubs: { m: THREE.Matrix4 }[] = [];
    const grass: { m: THREE.Matrix4; c: THREE.Color }[] = [];
    for (let s = 5; s < t.length - 10; s += 0.55) {
      const side = r() > 0.5 ? 1 : -1;
      t.point(s, side * (HALF_W + SHOULDER - 0.2 + r() * r() * 22), 0, p);
      if (t.roadDistance(p.x, p.z) < HALF_W + 1.3) continue;
      const y = hf.get(p.x, p.z);
      const high = smooth(150, 280, y);
      if (r() < high * 0.85) continue;
      if (r() < 0.1) shrubs.push({ m: this.matrix(p.x, y - 0.05, p.z, r() * 6, 0.35 + r() * 0.75) });
      else
        for (let k = 0; k < 2; k++) {
          const x = p.x + (r() - 0.5) * 2, z = p.z + (r() - 0.5) * 2;
          if (t.roadDistance(x, z) < HALF_W + 1.2) continue;
          grass.push({ m: this.matrix(x, hf.get(x, z) - 0.03, z, r() * 6, 0.6 + r() * 0.8), c: new THREE.Color().setHSL(0.1 + r() * 0.07, 0.4, 0.55 + r() * 0.2).multiplyScalar(1.6) });
        }
    }
    this.instanced(this.leafClump(280, 0.3, 0x1f2410, 0x6b6a2c, false), plantMat, shrubs, true, 100, 260);
    this.instanced(this.leafClump(34, 0.02, 0x352d12, 0xa98d48, true), plantMat, grass, false, 80, 170);
  }

  private flagString(a: THREE.Vector3, b: THREE.Vector3, sag: number, mat: THREE.Material) {
    const colors = [0x1c4fb8, 0xe8e6de, 0xc4271c, 0x1f8a3d, 0xf0b71a].map((c) => new THREE.Color(c));
    const len = a.distanceTo(b);
    const n = Math.floor(len / 0.52);
    const at = (u: number) => a.clone().lerp(b, u).add(new THREE.Vector3(0, -sag * 4 * u * (1 - u), 0));
    const pos: number[] = [], col: number[] = [], flag: number[] = [];
    for (let i = 0; i < n; i++) {
      const p0 = at((i + 0.08) / n), p1 = at((i + 0.86) / n);
      const h = 0.45, rows = 3;
      const c = colors[i % 5];
      for (let j = 0; j < rows; j++) {
        const u0 = j / rows, u1 = (j + 1) / rows;
        const q = [[p0, u0], [p0, u1], [p1, u0], [p1, u0], [p0, u1], [p1, u1]] as const;
        for (const [p, u] of q) {
          pos.push(p.x, p.y - u * h, p.z);
          col.push(c.r, c.g, c.b);
          flag.push(u, i * 0.7 + (p === p1 ? 0.8 : 0));
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute('aFlag', new THREE.Float32BufferAttribute(flag, 2));
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, mat);
    m.castShadow = true;
    this.group.add(m);
    const curve = new THREE.CatmullRomCurve3(Array.from({ length: 12 }, (_, i) => at(i / 11)));
    this.group.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 24, 0.018, 4), new THREE.MeshStandardMaterial({ color: 0x4a3b28, roughness: 1 })));
  }

  private flagMaterial() {
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, side: THREE.DoubleSide });
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uTime = shared.uTime;
      sh.uniforms.tNoise = { value: getTextures().noise };
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec2 aFlag;\nuniform float uTime;\nvarying vec2 vFl;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          float fw = sin(uTime * 7.0 + aFlag.y * 2.3 + position.x) + 0.5 * sin(uTime * 11.0 + aFlag.y * 4.1);
          transformed += vec3(0.07, 0.05, 0.11) * fw * aFlag.x;
          vFl = vec2(aFlag.y, aFlag.x);`);
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D tNoise;\nvarying vec2 vFl;')
        .replace('#include <color_fragment>', `#include <color_fragment>
          diffuseColor.rgb *= 0.65 + texture2D(tNoise, vFl * vec2(0.13, 0.31)).g * 0.7;`);
    };
    return mat;
  }

  private sign(s: number, side: number, tex: THREE.Texture, w: number, h: number) {
    const t = this.track;
    const sm = t.sampleAt(s);
    const p = t.point(s, side * (HALF_W + 1.7));
    const g = new THREE.Group();
    const post = weatheredMaterial(0x666a6e, 0.55, 0.7, 0.6);
    for (const x of w > 1.5 ? [-w * 0.35, w * 0.35] : [0]) {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 2, 8), post);
      m.position.set(x, 1, -0.05);
      m.castShadow = true;
      g.add(m);
    }
    const back = post;
    const face = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.45, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.12 });
    const board = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.06), [back, back, back, back, face, back]);
    board.position.y = 1.5 + h / 2;
    board.castShadow = true;
    g.add(board);
    g.position.copy(p);
    g.rotation.y = Math.atan2(-sm.tx, -sm.tz);
    this.group.add(g);
    this.colliders.push({ x: p.x, z: p.z, r: 0.35 });
  }

  private buildProps() {
    const t = this.track;
    const text = (label: string, sub: string, bg: string, fg: string, w = 256, h = 256) =>
      canvasTexture(w, h, (c) => {
        c.fillStyle = bg;
        c.fillRect(0, 0, w, h);
        c.strokeStyle = fg;
        c.lineWidth = 10;
        c.strokeRect(10, 10, w - 20, h - 20);
        c.fillStyle = fg;
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.font = `800 ${Math.min(h * 0.34, (w / label.length) * 1.4)}px system-ui, sans-serif`;
        c.fillText(label, w / 2, sub ? h * 0.4 : h / 2);
        c.font = `600 ${h * 0.13}px system-ui, sans-serif`;
        c.fillText(sub, w / 2, h * 0.72);
        const r = rng(label.length * 7 + w);
        for (let i = 0; i < 900; i++) {
          c.fillStyle = `rgba(60,40,20,${r() * 0.18})`;
          c.fillRect(r() * w, r() * h, 1 + r() * 4, 1 + r() * 4);
        }
      });
    const chevron = (dir: number) =>
      canvasTexture(384, 128, (c) => {
        c.fillStyle = '#e8b21a';
        c.fillRect(0, 0, 384, 128);
        c.fillStyle = '#16130e';
        for (let i = 0; i < 3; i++) {
          const x = 70 + i * 100;
          c.beginPath();
          const d = dir * 40;
          c.moveTo(x - d / 2, 15); c.lineTo(x + d, 64); c.lineTo(x - d / 2, 113);
          c.lineTo(x - d / 2 - d * 0.8, 113); c.lineTo(x + d * 0.2, 64); c.lineTo(x - d / 2 - d * 0.8, 15);
          c.fill();
        }
      });
    const chR = chevron(1), chL = chevron(-1);
    const hairpin = text('⮌ ⮎', 'HAIRPIN', '#e8b21a', '#16130e');
    const steep = text('14%', 'STEEP CLIMB', '#e8b21a', '#16130e');
    const fall = text('⚠', 'FALLING ROCKS', '#e8b21a', '#16130e');
    const ice = text('⚠', 'WET / ICE', '#e8b21a', '#16130e');
    let last = -100;
    for (let s = 60; s < t.length - 40; s += 4) {
      const sm = t.sampleAt(s);
      if (Math.abs(sm.curv) > 0.019 && s - last > 70) {
        last = s;
        this.sign(s - 34, 1, hairpin, 1.1, 1.1);
        const outer = sm.curv > 0 ? -1 : 1;
        for (let k = 0; k < 4; k++) {
          const q = s + k * 9;
          const c = t.sampleAt(q).curv;
          if (Math.abs(c) > 0.01) this.sign(q, outer, c > 0 ? chR : chL, 2.2, 0.72);
        }
      }
    }
    this.sign(t.length * 0.27, 1, steep, 1.1, 1.1);
    this.sign(t.length * 0.65, 1, steep, 1.1, 1.1);
    this.sign(t.length * 0.18, 1, fall, 1.1, 1.1);
    this.sign(t.length * 0.56, 1, ice, 1.1, 1.1);
    this.sign(34, 1, text('EVEREST VIEW', `SUMMIT ${(t.length / 1000).toFixed(1)} km ↑`, '#17472e', '#f4f1e6', 512, 256), 2.6, 1.3);

    const flagMat = this.flagMaterial();
    const poleMat = weatheredMaterial(0x6d4c31, 0.9, 0, 0.2);
    const pole = (p: THREE.Vector3, h: number) => {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.13, h + 1.5, 9), poleMat);
      m.position.set(p.x, p.y + h / 2 - 0.75, p.z);
      m.castShadow = true;
      this.group.add(m);
      return new THREE.Vector3(p.x, p.y + h, p.z);
    };
    // checkpoint gates
    t.checkpoints.forEach((s, i) => {
      const final = i === t.checkpoints.length - 1;
      const sm = t.sampleAt(s);
      const lamps: THREE.Mesh[] = [];
      const ends = [-1, 1].map((side) => {
        const base = t.point(s, side * (HALF_W + 0.75));
        const top = pole(base, 6);
        this.colliders.push({ x: base.x, z: base.z, r: 0.2 });
        for (let k = 0; k < 4; k++) {
          const lamp = glow(new THREE.Mesh(new THREE.SphereGeometry(0.16, 14, 10), emissiveMat(0xffa21f, 3)), 0xffa21f, 4);
          lamp.position.set(base.x - sm.rx * side * 0.14, base.y + 1.2 + k * 1.15, base.z - sm.rz * side * 0.14);
          this.group.add(lamp);
          lamps.push(lamp);
        }
        return top;
      });
      const strip = glow(new THREE.Mesh(new THREE.PlaneGeometry(HALF_W * 2, 0.22).rotateX(-Math.PI / 2), emissiveMat(0xffa21f, 1.6)), 0xffa21f, 1.5);
      strip.position.copy(t.point(s, 0, 0.09));
      strip.rotation.set(Math.atan(sm.slope), Math.atan2(-sm.tx, -sm.tz), 0, 'YXZ');
      this.group.add(strip);
      lamps.push(strip);
      this.flagString(ends[0], ends[1], 0.45, flagMat);
      const banner = canvasTexture(768, 128, (c) => {
        c.fillStyle = final ? '#7d1d15' : '#10243f';
        c.fillRect(0, 0, 768, 128);
        c.fillStyle = '#f6efe0';
        c.font = '800 64px system-ui, sans-serif';
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        c.fillText(final ? 'SUMMIT VIEWPOINT' : `CHECKPOINT ${i + 1}`, 384, 68);
      });
      const b = new THREE.Mesh(new THREE.PlaneGeometry(7.2, 1.2), new THREE.MeshStandardMaterial({ map: banner, side: THREE.FrontSide, roughness: 0.8, emissive: 0xffffff, emissiveMap: banner, emissiveIntensity: 0.15 }));
      b.position.copy(t.point(s, 0, 5));
      b.rotation.y = Math.atan2(-sm.tx, -sm.tz);
      const b2 = b.clone();
      b2.rotation.y += Math.PI;
      this.group.add(b, b2);
      this.gates.push({ s, lamps, passed: false });
    });
    // prayer flag lines strung beside the road
    const r = rng(8);
    for (let s = 90; s < t.length - 60; s += 105 + r() * 60) {
      const side = r() > 0.5 ? 1 : -1;
      const a = t.point(s, side * (HALF_W + 3)), b = t.point(s + 16, side * (HALF_W + 6));
      if (t.roadDistance(b.x, b.z) < HALF_W + 2) continue;
      a.y = this.hf.get(a.x, a.z);
      b.y = this.hf.get(b.x, b.z);
      this.flagString(pole(a, 4.6), pole(b, 3.6), 1, flagMat);
    }
  }

  private buildSummit() {
    const t = this.track;
    const end = t.samples[t.samples.length - 1];
    const cx = end.x, cz = end.z - 6, y = end.y;
    const stone = rockMaterial(0x827568, false);
    const add = (g: THREE.BufferGeometry, m: THREE.Material, x: number, yy: number, z: number) => {
      const mesh = new THREE.Mesh(g, m);
      mesh.position.set(x, yy, z);
      mesh.castShadow = mesh.receiveShadow = true;
      this.group.add(mesh);
      return mesh;
    };
    add(new THREE.CylinderGeometry(17, 19, 7, 64), stone, cx, y - 3.56, cz);
    // parapet of individual stone blocks facing Everest
    const r = rng(3);
    for (let a = -2.3; a <= 2.3; a += 0.095) {
      for (let k = 0; k < 2; k++) {
        const b = add(new THREE.BoxGeometry(1.45 + r() * 0.2, 0.34, 0.6), stone, cx + Math.sin(a) * 16, y + 0.12 + k * 0.33, cz - Math.cos(a) * 16);
        b.rotation.y = -a + (r() - 0.5) * 0.12;
      }
      this.colliders.push({ x: cx + Math.sin(a) * 16, z: cz - Math.cos(a) * 16, r: 0.9 });
    }
    // chorten
    const white = weatheredMaterial(0xd8d2c4, 0.85, 0, 0.3);
    const gold = weatheredMaterial(0xc9962c, 0.35, 0.85, 0.3);
    const sx = cx - 11.5, sz = cz - 5;
    add(new THREE.BoxGeometry(4.2, 0.7, 4.2), white, sx, y + 0.3, sz);
    add(new THREE.BoxGeometry(3.3, 0.7, 3.3), white, sx, y + 1.0, sz);
    add(new THREE.SphereGeometry(1.45, 32, 20, 0, Math.PI * 2, 0, Math.PI * 0.62), white, sx, y + 2.0, sz);
    add(new THREE.BoxGeometry(1.2, 0.8, 1.2), gold, sx, y + 3.7, sz);
    add(new THREE.ConeGeometry(0.62, 2.2, 24), gold, sx, y + 5.2, sz);
    add(new THREE.SphereGeometry(0.22, 16, 12), gold, sx, y + 6.45, sz);
    this.colliders.push({ x: sx, z: sz, r: 2.8 });
    const flags = this.flagMaterial();
    const top = new THREE.Vector3(sx, y + 6.3, sz);
    for (const [dx, dz] of [[-4, 12], [9, -9], [-5, -10], [8, 13]]) {
      const p = new THREE.Vector3(sx + dx, y + 0.3, sz + dz);
      add(new THREE.CylinderGeometry(0.07, 0.09, 1.2, 8), white, p.x, y + 0.4, p.z);
      p.y = y + 1;
      this.flagString(top, p, 0.5, flags);
    }
  }

  private mountainMesh(
    nx: number, nz: number, vert: (i: number, j: number) => [number, number],
    height: (x: number, z: number) => number, mat: THREE.Material, step: number, flip = false,
  ) {
    const pos = new Float32Array(nx * nz * 3), bake = new Float32Array(nx * nz * 2);
    const idx: number[] = [];
    for (let j = 0; j < nz; j++)
      for (let i = 0; i < nx; i++) {
        const k = j * nx + i;
        const [x, z] = vert(i, j);
        const y = height(x, z);
        pos.set([x, y, z], k * 3);
        const around = (height(x - step, z) + height(x + step, z) + height(x, z - step) + height(x, z + step)) / 4;
        bake.set([this.bake(x, y + step * 0.08, z, height, step * 1.2, 11), clamp(1 - (around - y) / (step * 0.7), 0.4, 1)], k * 2);
        if (i < nx - 1 && j < nz - 1) {
          if (flip) idx.push(k, k + 1, k + nx, k + 1, k + nx + 1, k + nx);
          else idx.push(k, k + nx, k + 1, k + 1, k + nx, k + nx + 1);
        }
      }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aBake', new THREE.BufferAttribute(bake, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    this.group.add(new THREE.Mesh(g, mat));
  }

  private buildEverest() {
    const E = EVEREST;
    // faces at +-60 degrees from the viewer and one behind: a ridge points at the player
    const pyramid = (x: number, z: number, px: number, pz: number, H: number, slope: number, rot: number, sx = 1) => {
      const dx = (x - px) / sx, dz = z - pz;
      const wx = dx + (fbm(x * 0.0035, z * 0.0035, 3, 61) - 0.5) * 210;
      const wz = dz + (fbm(x * 0.0035, z * 0.0035, 3, 62) - 0.5) * 210;
      let m = -1e9;
      for (let k = 0; k < 3; k++) {
        const a = rot + (k * Math.PI * 2) / 3;
        m = Math.max(m, wx * Math.sin(a) + wz * Math.cos(a));
      }
      const d = m * 0.72 + Math.hypot(wx, wz) * 0.28;
      // steep summit cone easing into broad shoulders
      return H - slope * d * (1.12 - 0.3 * smooth(100, 1200, d));
    };
    const height = (x: number, z: number) => {
      let h = pyramid(x, z, E.x, E.z, E.y, 1.18, 1.05);
      h = Math.max(h, pyramid(x, z, E.x + 800, E.z + 120, E.y - 420, 1.25, 0.6)); // Lhotse
      h = Math.max(h, pyramid(x, z, E.x - 760, E.z + 500, E.y - 690, 1.1, 0.2, 1.35)); // Nuptse
      h = Math.max(h, pyramid(x, z, E.x - 1500, E.z - 100, E.y - 880, 1.0, 1.7));
      h = Math.max(h, pyramid(x, z, E.x + 1700, E.z + 300, E.y - 1050, 1.0, 0.4));
      const rough = smooth(20, 420, Math.hypot(x - E.x, z - E.z));
      h += (ridged(x * 0.0046, z * 0.0046, 5, 40) - 0.45) * 165 * (0.25 + rough * 0.75);
      h += (ridged(x * 0.019, z * 0.019, 3, 41) - 0.4) * 32;
      const edge = smooth(1700, 2250, Math.abs(x - E.x)) + smooth(1000, 1500, Math.abs(z - E.z));
      return lerp(h, -300, clamp(edge, 0, 1));
    };
    this.mountainMesh(341, 241,
      (i, j) => [E.x - 2300 + (i / 340) * 4600, E.z - 1500 + (j / 240) * 3000],
      height, mountainMaterial(380), 16);
  }

  private buildRanges() {
    const cx = 0, cz = -460;
    const height = (x: number, z: number) => {
      const dx = x - cx, dz = z - cz, r = Math.hypot(dx, dz);
      let amp = smooth(1050, 2500, r);
      const nearE = Math.hypot(x - EVEREST.x, z - EVEREST.z);
      amp *= 0.18 + 0.82 * smooth(1500, 2900, nearE);
      // keep a saddle towards the sun
      amp *= 1 - 0.45 * smooth(0.85, 0.99, (dx * SUN_DIR.x + dz * SUN_DIR.z) / (r * Math.hypot(SUN_DIR.x, SUN_DIR.z) + 1));
      const big = ridged(x * 0.00095, z * 0.00095, 5, 77);
      const front = smooth(750, 1200, r) * (1 - smooth(1800, 2600, r)) * ridged(x * 0.0028, z * 0.0028, 4, 78) * 330;
      return -270 + Math.pow(big, 1.5) * 1350 * amp + front + ridged(x * 0.006, z * 0.006, 3, 79) * 70 * smooth(700, 1600, r);
    };
    const NA = 440, NR = 100;
    this.mountainMesh(NA + 1, NR,
      (i, j) => {
        const a = (i / NA) * Math.PI * 2, r = 250 + Math.pow(j / (NR - 1), 1.25) * 7200;
        return [cx + Math.cos(a) * r, cz + Math.sin(a) * r];
      },
      height, mountainMaterial(230), 45, true);
  }

  private buildSky() {
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: { uSun: { value: SUN_DIR }, uTime: shared.uTime, tNoise: { value: getTextures().noise } },
      vertexShader: `varying vec3 vDir;
        void main() {
          vDir = position;
          vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
          gl_Position = p.xyww;
        }`,
      fragmentShader: `uniform vec3 uSun; uniform float uTime; uniform sampler2D tNoise; varying vec3 vDir;
        void main() {
          vec3 d = normalize(vDir);
          float h = max(d.y, 0.0);
          float sd = max(dot(d, uSun), 0.0);
          vec3 zen = vec3(0.035, 0.11, 0.33), mid = vec3(0.17, 0.36, 0.68), hor = vec3(0.55, 0.66, 0.82);
          vec3 col = mix(hor, mid, smoothstep(0.0, 0.2, h));
          col = mix(col, zen, smoothstep(0.15, 0.75, h));
          vec2 flat2 = normalize(d.xz + 1e-5), s2 = normalize(uSun.xz);
          float toward = pow(max(dot(flat2, s2), 0.0), 3.0);
          col = mix(col, vec3(1.15, 0.68, 0.36), toward * exp(-h * 6.0) * 0.85);
          col += vec3(1.0, 0.62, 0.3) * (pow(sd, 8.0) * 0.25 + pow(sd, 90.0) * 0.9);
          col += vec3(1.0, 0.82, 0.55) * smoothstep(0.99962, 0.99985, dot(d, uSun)) * 28.0;
          if (d.y > 0.01) {
            vec2 uv = d.xz / (d.y + 0.16);
            vec2 w = vec2(uTime * 0.0016, 0.0);
            float c = texture2D(tNoise, uv * vec2(0.11, 0.2) + w).r * 0.62
              + texture2D(tNoise, uv * vec2(0.31, 0.55) + w * 2.0).g * 0.28
              + texture2D(tNoise, uv * 1.3).g * 0.1;
            float cl = smoothstep(0.52, 0.8, c) * smoothstep(0.01, 0.12, d.y) * (1.0 - smoothstep(0.55, 0.9, d.y) * 0.6);
            vec3 cc = mix(vec3(0.55, 0.6, 0.75), vec3(1.3, 0.95, 0.72), toward * 0.7 + 0.2);
            cc += vec3(1.5, 0.9, 0.4) * pow(sd, 12.0);
            col = mix(col, cc, cl * 0.85);
          }
          col = mix(col, vec3(0.30, 0.38, 0.52), smoothstep(0.0, -0.2, d.y));
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(100, 48, 24), mat);
    this.sky.frustumCulled = false;
    this.sky.renderOrder = -10;
    this.group.add(this.sky);
  }
}
