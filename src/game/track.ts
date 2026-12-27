import * as THREE from 'three';
import { clamp, fbm, ridged, smooth, lerp } from './noise';

export const HALF_W = 5.6;
export const SHOULDER = 1.7;
export const STEP = 2;

/** Road control points (x, z). The road climbs towards -z in switchbacks. */
const CTRL: [number, number][] = [
  [0, 215], [0, 140], [40, 92], [128, 70], [176, 40], [165, 3], [118, -12], [20, -6], [-82, -20],
  [-146, -44], [-152, -84], [-112, -102], [-20, -94], [80, -108], [148, -136], [157, -178], [112, -201],
  [10, -194], [-90, -214], [-131, -248], [-112, -290], [-50, -301], [20, -328], [32, -378], [-30, -421],
  [-62, -470], [-22, -520], [58, -540], [110, -588], [92, -650], [30, -682], [0, -740], [0, -800],
];
const SCALE = 1.35;

export interface Sample {
  x: number; y: number; z: number;
  tx: number; tz: number; // horizontal unit tangent
  rx: number; rz: number; // right vector
  s: number;
  slope: number; // dy/ds
  curv: number; // signed, + = turning right
  barL: boolean; barR: boolean;
}

export interface RoadHit {
  i: number; s: number; lat: number; y: number; dist: number; slope: number;
}

export class Track {
  samples: Sample[] = [];
  length = 0;
  checkpoints: number[] = [];
  private grid = new Map<number, number[]>();
  private coarse: Sample[] = [];
  summit!: Sample;

  constructor() {
    const curve = new THREE.CatmullRomCurve3(
      CTRL.map(([x, z]) => new THREE.Vector3(x * SCALE, 0, z * SCALE)), false, 'centripetal');
    curve.arcLengthDivisions = 4000;
    const len = curve.getLength();
    const n = Math.floor(len / STEP);
    const pts = curve.getSpacedPoints(n);
    let y = 0;
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      const p = pts[i];
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n, i + 1)];
      const tl = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      const tx = (b.x - a.x) / tl, tz = (b.z - a.z) / tl;
      // grade profile: steady climb with steep sections and short rests
      let grade = 0.095 + Math.sin(u * 23) * 0.025 + Math.sin(u * 9 + 1) * 0.02;
      grade += smooth(0.28, 0.31, u) * (1 - smooth(0.36, 0.39, u)) * 0.045;
      grade += smooth(0.66, 0.69, u) * (1 - smooth(0.74, 0.77, u)) * 0.05;
      grade -= smooth(0.5, 0.52, u) * (1 - smooth(0.55, 0.57, u)) * 0.13; // brief descent
      grade *= smooth(0, 0.04, u) * (1 - smooth(0.95, 0.98, u));
      const s = i * (len / n);
      this.samples.push({ x: p.x, y, z: p.z, tx, tz, rx: -tz, rz: tx, s, slope: grade, curv: 0, barL: false, barR: false });
      y += grade * (len / n);
    }
    this.length = this.samples[n].s;
    for (let i = 4; i < n - 4; i++) {
      const a = this.samples[i - 4], b = this.samples[i + 4];
      const cross = a.tx * b.tz - a.tz * b.tx;
      this.samples[i].curv = Math.asin(clamp(cross, -1, 1)) / (8 * STEP);
    }
    this.samples.forEach((sm, i) => {
      const k = 1 / 20;
      cellsAdd(this.grid, Math.floor(sm.x * k), Math.floor(sm.z * k), i);
      if (i % 8 === 0) this.coarse.push(sm);
    });
    this.summit = this.samples[n - 6];
    const cps = 7;
    for (let c = 1; c <= cps; c++) this.checkpoints.push((this.length - 14) * (c / cps));
    // barriers on the exposed side
    for (let i = 0; i <= n; i++) {
      const sm = this.samples[i];
      const hl = this.naturalHeight(sm.x - sm.rx * 22, sm.z - sm.rz * 22);
      const hr = this.naturalHeight(sm.x + sm.rx * 22, sm.z + sm.rz * 22);
      const sharp = Math.abs(sm.curv) > 0.012;
      sm.barL = hl < sm.y - 0.5 || (sharp && sm.curv > 0);
      sm.barR = hr < sm.y - 0.5 || (sharp && sm.curv < 0);
    }
  }

  sampleAt(s: number) {
    return this.samples[clamp(Math.round(s / STEP), 0, this.samples.length - 1)];
  }

  /** World position at road coordinates. */
  point(s: number, lat: number, up = 0, out = new THREE.Vector3()) {
    const f = clamp(s / STEP, 0, this.samples.length - 1.001);
    const i = Math.floor(f), t = f - i;
    const a = this.samples[i], b = this.samples[i + 1];
    const rx = lerp(a.rx, b.rx, t), rz = lerp(a.rz, b.rz, t);
    return out.set(lerp(a.x, b.x, t) + rx * lat, lerp(a.y, b.y, t) + up, lerp(a.z, b.z, t) + rz * lat);
  }

  private project(i: number, x: number, z: number): RoadHit {
    const n = this.samples.length;
    let a = this.samples[i];
    let along = (x - a.x) * a.tx + (z - a.z) * a.tz;
    if (along < 0 && i > 0) {
      i--;
      a = this.samples[i];
      along = (x - a.x) * a.tx + (z - a.z) * a.tz;
    }
    const b = this.samples[Math.min(n - 1, i + 1)];
    const t = clamp(along / STEP, 0, 1);
    const cx = lerp(a.x, b.x, t), cz = lerp(a.z, b.z, t);
    const lat = (x - cx) * a.rx + (z - cz) * a.rz;
    return { i, s: a.s + t * STEP, lat, y: lerp(a.y, b.y, t), dist: Math.hypot(x - cx, z - cz), slope: a.slope };
  }

  /** Nearest road point, searching around a previous index first (keeps switchback legs apart). */
  locate(x: number, z: number, hint: number): RoadHit {
    let best = -1, bd = 1e18;
    const n = this.samples.length;
    for (let i = Math.max(0, hint - 30); i < Math.min(n, hint + 30); i++) {
      const s = this.samples[i];
      const d = (s.x - x) ** 2 + (s.z - z) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    return this.project(best, x, z);
  }

  /** Nearest road index anywhere within radius, or -1. */
  nearest(x: number, z: number, radius = 40): number {
    const k = 1 / 20;
    const r = Math.ceil(radius * k);
    const gx = Math.floor(x * k), gz = Math.floor(z * k);
    let best = -1, bd = radius * radius;
    for (let j = -r; j <= r; j++)
      for (let i = -r; i <= r; i++) {
        const c = this.grid.get(cellKey(gx + i, gz + j));
        if (!c) continue;
        for (const idx of c) {
          const s = this.samples[idx];
          const d = (s.x - x) ** 2 + (s.z - z) ** 2;
          if (d < bd) { bd = d; best = idx; }
        }
      }
    return best;
  }

  roadDistance(x: number, z: number, radius = 40) {
    const i = this.nearest(x, z, radius);
    return i < 0 ? radius : this.project(i, x, z).dist;
  }

  private idwCache = new Map<number, number>();
  private idwAt(gx: number, gz: number) {
    const key = cellKey(gx, gz);
    let v = this.idwCache.get(key);
    if (v === undefined) {
      const x = gx * 12, z = gz * 12;
      let sw = 0, sh = 0;
      for (const s of this.coarse) {
        const d = (s.x - x) ** 2 + (s.z - z) ** 2 + 350;
        const w = 1 / (d * d);
        sw += w;
        sh += w * s.y;
      }
      v = sh / sw;
      this.idwCache.set(key, v);
    }
    return v;
  }

  /** Smooth base elevation following the road heights. */
  private baseHeight(x: number, z: number) {
    const fx = x / 12, fz = z / 12, ix = Math.floor(fx), iz = Math.floor(fz);
    const tx = fx - ix, tz = fz - iz;
    return lerp(
      lerp(this.idwAt(ix, iz), this.idwAt(ix + 1, iz), tx),
      lerp(this.idwAt(ix, iz + 1), this.idwAt(ix + 1, iz + 1), tx), tz);
  }

  naturalHeight(x: number, z: number) {
    let h = this.baseHeight(x, z);
    // cliffs rising on the west side, a deep valley falling away on the east
    const west = Math.max(0, -228 - x + (fbm(z * 0.011, 3.1, 3) - 0.5) * 80);
    h += Math.min(west * 0.95, 130) * (0.55 + ridged(x * 0.012, z * 0.012, 4, 4) * 0.9);
    const east = Math.max(0, x - 262 + (fbm(z * 0.013, 8.7, 3) - 0.5) * 70);
    h -= Math.min(east * 0.8, 120 + fbm(x * 0.01, z * 0.01, 2) * 40);
    h += smooth(380, 520, x) * ridged(x * 0.006, z * 0.006, 4, 12) * 150;
    // drop away beyond the summit viewpoint to open the Everest panorama
    const beyond = Math.max(0, -1100 - z);
    h -= Math.min(beyond * 0.75, 190);
    h += smooth(230, 380, z) * ridged(x * 0.008, z * 0.008, 4, 33) * 70;
    // gentler relief on the sunward side so the low sun reaches the road
    h += (ridged(x * 0.021, z * 0.021, 4, 2) - 0.45) * lerp(17, 7, smooth(20, 140, x)) + (fbm(x * 0.09, z * 0.09, 3, 5) - 0.5) * 3.2;
    const edge = Math.max(0, Math.abs(x) - 535, -1370 - z, z - 450);
    return edge > 0 ? lerp(h, -240, smooth(0, 105, edge)) : h;
  }

  /** Terrain height including the road cut. */
  terrainHeight(x: number, z: number) {
    const idx = this.nearest(x, z, 48);
    const nat = this.naturalHeight(x, z);
    if (idx < 0) return nat;
    const hit = this.project(idx, x, z);
    const d = hit.dist;
    const flat = HALF_W + SHOULDER + 2.6;
    if (d <= flat) {
      // where two legs run close, keep the ground below the lower one
      return hit.y - 0.42;
    }
    // weighted blend of surrounding road heights to avoid seams between legs
    let sw = 0, sh = 0;
    const k = 1 / 20;
    const gx = Math.floor(x * k), gz = Math.floor(z * k);
    for (let j = -3; j <= 3; j++)
      for (let i = -3; i <= 3; i++) {
        const c = this.grid.get(cellKey(gx + i, gz + j));
        if (!c) continue;
        for (let q = 0; q < c.length; q += 2) {
          const s = this.samples[c[q]];
          const dd = (s.x - x) ** 2 + (s.z - z) ** 2;
          if (dd > 3600) continue;
          const f = 1 - dd / 3600;
          const w = (f * f) / (dd * dd + 40);
          sw += w;
          sh += w * s.y;
        }
      }
    const near = sw > 0 ? sh / sw : hit.y;
    const cut = lerp(hit.y - 0.42, near - 0.6, smooth(flat, flat + 9, d));
    let t = smooth(flat + 2, flat + 30, d);
    // uphill side: steep rock face close to the road
    if (nat > cut) t = Math.pow(smooth(flat, flat + 24, d), 0.7);
    return lerp(cut, nat, t);
  }
}

function cellKey(x: number, z: number) {
  return (x + 2048) * 4096 + (z + 2048);
}
function cellsAdd(m: Map<number, number[]>, x: number, z: number, v: number) {
  const k = cellKey(x, z);
  const a = m.get(k);
  if (a) a.push(v);
  else m.set(k, [v]);
}

/** Cached height grid used for physics, props and baked sun shadows. */
export class HeightField {
  x0 = -640; z0 = -1480; cell = 3.5;
  nx = Math.ceil(1280 / 3.5) + 1;
  nz = Math.ceil(2040 / 3.5) + 1;
  h = new Float32Array(this.nx * this.nz);
  fill(track: Track, from: number, to: number) {
    for (let j = from; j < to; j++)
      for (let i = 0; i < this.nx; i++)
        this.h[j * this.nx + i] = track.terrainHeight(this.x0 + i * this.cell, this.z0 + j * this.cell);
  }
  get(x: number, z: number) {
    const fx = clamp((x - this.x0) / this.cell, 0, this.nx - 1.001);
    const fz = clamp((z - this.z0) / this.cell, 0, this.nz - 1.001);
    const i = Math.floor(fx), j = Math.floor(fz), tx = fx - i, tz = fz - j;
    const a = this.h[j * this.nx + i], b = this.h[j * this.nx + i + 1];
    const c = this.h[(j + 1) * this.nx + i], d = this.h[(j + 1) * this.nx + i + 1];
    // match the mesh triangulation
    return tx + tz <= 1 ? a + (b - a) * tx + (c - a) * tz : d + (c - d) * (1 - tx) + (b - d) * (1 - tz);
  }
}

/** Surface wetness shared by rendering and physics. */
export function wetnessAt(s: number, lat: number) {
  const patch = fbm(s * 0.018, lat * 0.09 + 4, 3, 91);
  const wet = smooth(0.54, 0.64, patch);
  const puddleN = fbm(s * 0.11, lat * 0.32, 3, 123);
  const rut = 1 - Math.min(1, Math.abs(Math.abs(lat) - 2.3) / 2.2) * 0.35;
  const puddle = wet * smooth(0.55, 0.64, puddleN * rut + 0.05);
  return { wet, puddle };
}
