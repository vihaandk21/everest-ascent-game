import * as THREE from 'three';

export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

export function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash(x: number, y: number, seed: number) {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Value noise in [0,1]; `period` > 0 makes it tileable. */
export function vnoise(x: number, y: number, seed = 0, period = 0) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  let x0 = xi, x1 = xi + 1, y0 = yi, y1 = yi + 1;
  if (period > 0) {
    x0 = ((x0 % period) + period) % period;
    x1 = ((x1 % period) + period) % period;
    y0 = ((y0 % period) + period) % period;
    y1 = ((y1 % period) + period) % period;
  }
  return lerp(lerp(hash(x0, y0, seed), hash(x1, y0, seed), u), lerp(hash(x0, y1, seed), hash(x1, y1, seed), u), v);
}

export function fbm(x: number, y: number, oct = 4, seed = 0) {
  let a = 0.5, f = 1, sum = 0, n = 0;
  for (let i = 0; i < oct; i++) {
    sum += a * vnoise(x * f, y * f, seed + i * 17);
    n += a;
    a *= 0.5;
    f *= 2.03;
  }
  return sum / n;
}

export function ridged(x: number, y: number, oct = 4, seed = 0) {
  let a = 0.5, f = 1, sum = 0, n = 0;
  for (let i = 0; i < oct; i++) {
    const r = 1 - Math.abs(vnoise(x * f, y * f, seed + i * 31) * 2 - 1);
    sum += a * r * r;
    n += a;
    a *= 0.5;
    f *= 2.07;
  }
  return sum / n;
}

function tileFbm(u: number, v: number, base: number, oct: number, seed: number) {
  let a = 0.5, p = base, sum = 0, n = 0;
  for (let i = 0; i < oct; i++) {
    sum += a * vnoise(u * p, v * p, seed + i * 7, p);
    n += a;
    a *= 0.55;
    p *= 2;
  }
  return sum / n;
}

/** Tileable worley: returns distance between the two nearest points (0 on cell borders). */
function worley(u: number, v: number, p: number, seed: number) {
  const x = u * p, y = v * p;
  const xi = Math.floor(x), yi = Math.floor(y);
  let f1 = 9, f2 = 9;
  for (let j = -1; j <= 1; j++)
    for (let i = -1; i <= 1; i++) {
      const cx = xi + i, cy = yi + j;
      const wx = ((cx % p) + p) % p, wy = ((cy % p) + p) % p;
      const dx = cx + hash(wx, wy, seed) - x;
      const dy = cy + hash(wx, wy, seed + 1) - y;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < f1) {
        f2 = f1;
        f1 = d;
      } else if (d < f2) f2 = d;
    }
  return [f1, f2 - f1];
}

function dataTex(data: Uint8Array<ArrayBuffer>, size: number) {
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 8;
  t.needsUpdate = true;
  return t;
}

function normalFromHeight(h: Float32Array, size: number, strength: number) {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const l = h[y * size + ((x - 1 + size) % size)];
      const r = h[y * size + ((x + 1) % size)];
      const d = h[((y - 1 + size) % size) * size + x];
      const u = h[((y + 1) % size) * size + x];
      let nx = (l - r) * strength, ny = (d - u) * strength, nz = 1;
      const len = Math.hypot(nx, ny, nz);
      nx /= len; ny /= len; nz /= len;
      const i = (y * size + x) * 4;
      data[i] = (nx * 0.5 + 0.5) * 255;
      data[i + 1] = (ny * 0.5 + 0.5) * 255;
      data[i + 2] = (nz * 0.5 + 0.5) * 255;
      data[i + 3] = clamp(h[y * size + x], 0, 1) * 255;
    }
  return dataTex(data, size);
}

export interface NoiseTextures {
  noise: THREE.DataTexture; // r: large patches, g: medium, b: fine grain, a: cracks
  asphaltN: THREE.DataTexture;
  rockN: THREE.DataTexture;
  snowN: THREE.DataTexture;
}

let cache: NoiseTextures | null = null;

export function getTextures(): NoiseTextures {
  if (cache) return cache;
  const S = 512;
  const noise = new Uint8Array(S * S * 4);
  const asphalt = new Float32Array(S * S);
  const rock = new Float32Array(S * S);
  const snow = new Float32Array(S * S);
  const stretch = (v: number) => clamp((v - 0.5) * 1.7 + 0.5, 0, 1);
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const u = x / S, v = y / S, i = y * S + x;
      const big = tileFbm(u, v, 4, 5, 1);
      const mid = tileFbm(u, v, 16, 4, 2);
      const fine = tileFbm(u, v, 128, 2, 3);
      const wu = u + (tileFbm(u, v, 8, 3, 11) - 0.5) * 0.09;
      const wv = v + (tileFbm(u, v, 8, 3, 12) - 0.5) * 0.09;
      const [, edge] = worley(wu, wv, 7, 21);
      const crack = 1 - smooth(0.0, 0.06, edge);
      noise[i * 4] = stretch(big) * 255;
      noise[i * 4 + 1] = stretch(mid) * 255;
      noise[i * 4 + 2] = stretch(fine) * 255;
      noise[i * 4 + 3] = crack * smooth(0.42, 0.6, tileFbm(u, v, 6, 3, 9)) * 255;

      const [g1] = worley(u, v, 90, 5);
      const [g2] = worley(u, v, 42, 6);
      asphalt[i] = clamp((1 - g1) * 0.5 + (1 - g2) * 0.25 + fine * 0.3 - crack * 0.5 * smooth(0.45, 0.65, big), 0, 1);

      const [, e1] = worley(wu, wv, 6, 31);
      const [, e2] = worley(wu, wv, 19, 32);
      let rf = 0, a = 0.5, p = 6;
      for (let o = 0; o < 5; o++) {
        const r = 1 - Math.abs(vnoise(wu * p, wv * p, 50 + o, p) * 2 - 1);
        rf += a * r * r;
        a *= 0.55;
        p *= 2;
      }
      rock[i] = clamp(rf * 0.8 + Math.min(e1, 0.35) * 0.6 + Math.min(e2, 0.3) * 0.3, 0, 1);
      snow[i] = clamp(tileFbm(u, v, 6, 4, 70) * 0.8 + tileFbm(u + v * 0, v, 64, 2, 71) * 0.14, 0, 1);
    }
  cache = {
    noise: dataTex(noise, S),
    asphaltN: normalFromHeight(asphalt, S, 3.2),
    rockN: normalFromHeight(rock, S, 6),
    snowN: normalFromHeight(snow, S, 5),
  };
  return cache;
}
