import * as THREE from 'three';
import { shared } from './materials';

const MAX = 700;

/** Pooled soft particles for tyre smoke, wet spray and dust. */
export class Puffs {
  points: THREE.Points;
  private pos = new Float32Array(MAX * 3);
  private vel = new Float32Array(MAX * 3);
  private data = new Float32Array(MAX * 4); // size, alpha, tone, seed
  private life = new Float32Array(MAX);
  private max = new Float32Array(MAX);
  private base = new Float32Array(MAX * 3); // alpha, growth, gravity
  private next = 0;

  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute('aData', new THREE.BufferAttribute(this.data, 4));
    const m = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { uScale: { value: 600 } },
      vertexShader: `attribute vec4 aData; uniform float uScale; varying vec4 vD;
        void main() {
          vD = aData;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = min(240.0, aData.x * uScale / max(0.5, -mv.z));
        }`,
      fragmentShader: `varying vec4 vD;
        void main() {
          vec2 p = gl_PointCoord - 0.5;
          float a = atan(p.y, p.x);
          float r = length(p) * (1.0 + 0.16 * sin(a * 5.0 + vD.w * 40.0) + 0.1 * sin(a * 9.0 - vD.w * 17.0));
          float al = smoothstep(0.5, 0.1, r) * vD.y;
          if (al < 0.003) discard;
          gl_FragColor = vec4(vec3(vD.z) * vec3(1.05, 0.98, 0.92), al);
        }`,
    });
    this.points = new THREE.Points(g, m);
    this.points.frustumCulled = false;
  }

  emit(p: THREE.Vector3, v: THREE.Vector3, o: { size: number; alpha: number; tone: number; life: number; grow: number; gravity: number }) {
    const i = this.next;
    this.next = (this.next + 1) % MAX;
    this.pos.set([p.x, p.y, p.z], i * 3);
    this.vel.set([v.x, v.y, v.z], i * 3);
    this.data.set([o.size, o.alpha, o.tone, Math.random()], i * 4);
    this.life[i] = this.max[i] = o.life;
    this.base.set([o.alpha, o.grow, o.gravity], i * 3);
  }

  update(dt: number) {
    for (let i = 0; i < MAX; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt;
      const k = i * 3;
      this.vel[k + 1] -= this.base[k + 2] * dt;
      for (let c = 0; c < 3; c++) {
        this.pos[k + c] += this.vel[k + c] * dt;
        this.vel[k + c] *= 1 - dt * 1.2;
      }
      this.data[i * 4] += this.base[k + 1] * dt;
      this.data[i * 4 + 1] = Math.max(0, this.base[k] * (this.life[i] / this.max[i]));
    }
    this.points.geometry.attributes.position.needsUpdate = true;
    this.points.geometry.attributes.aData.needsUpdate = true;
  }

  clear() {
    this.life.fill(0);
    this.data.fill(0);
    this.points.geometry.attributes.aData.needsUpdate = true;
  }
}

const SKIDS = 1400;

/** Ring buffer of tyre mark quads. */
export class SkidMarks {
  mesh: THREE.Mesh;
  private pos = new Float32Array(SKIDS * 18);
  private col = new Float32Array(SKIDS * 24);
  private last: (THREE.Vector3 | null)[] = [null, null, null, null];
  private next = 0;

  constructor() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(this.col, 4));
    this.mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
    }));
    this.mesh.frustumCulled = false;
  }

  add(wheel: number, p: THREE.Vector3, strength: number) {
    const prev = this.last[wheel];
    if (strength <= 0) { this.last[wheel] = null; return; }
    if (!prev) { this.last[wheel] = p.clone(); return; }
    const d = p.distanceTo(prev);
    if (d < 0.25) return;
    if (d < 4) {
      const sx = (-(p.z - prev.z) / d) * 0.13, sz = ((p.x - prev.x) / d) * 0.13;
      const a = [prev.x + sx, prev.y, prev.z + sz], b = [prev.x - sx, prev.y, prev.z - sz];
      const c = [p.x + sx, p.y, p.z + sz], e = [p.x - sx, p.y, p.z - sz];
      const i = this.next;
      this.next = (this.next + 1) % SKIDS;
      this.pos.set([...a, ...b, ...c, ...b, ...e, ...c], i * 18);
      const al = Math.min(0.72, strength);
      for (let k = 0; k < 6; k++) this.col.set([0.004, 0.003, 0.003, al], i * 24 + k * 4);
      this.mesh.geometry.attributes.position.needsUpdate = true;
      this.mesh.geometry.attributes.color.needsUpdate = true;
    }
    prev.copy(p);
  }

  clear() {
    this.pos.fill(0);
    this.last = [null, null, null, null];
    this.mesh.geometry.attributes.position.needsUpdate = true;
  }
}

/** Wind-blown snow in a box that follows the camera. */
export function createSnow(count: number) {
  const pos = new Float32Array(count * 3);
  for (let i = 0; i < count * 3; i++) pos[i] = Math.random();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const m = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { uTime: shared.uTime, uCam: { value: new THREE.Vector3() }, uAmount: { value: 0 }, uScale: { value: 600 } },
    vertexShader: `uniform float uTime, uScale, uAmount; uniform vec3 uCam; varying float vA;
      void main() {
        vec3 box = vec3(70.0, 28.0, 70.0);
        vec3 wind = vec3(-7.0, -0.9, 2.5) * (0.7 + position.y * 0.6);
        vec3 p = position * box + wind * uTime;
        p.y += sin(uTime * 2.0 + position.x * 40.0) * 0.5;
        p = mod(p - uCam + box * 0.5, box) - box * 0.5 + uCam;
        vec4 mv = viewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp((0.035 + position.z * 0.035) * uScale / -mv.z, 1.0, 9.0);
        vA = uAmount * smoothstep(1.0, 4.0, -mv.z) * (1.0 - smoothstep(20.0, 36.0, -mv.z));
      }`,
    fragmentShader: `varying float vA;
      void main() {
        float a = smoothstep(0.5, 0.15, length(gl_PointCoord - 0.5)) * vA;
        if (a < 0.01) discard;
        gl_FragColor = vec4(1.0, 0.98, 0.96, a);
      }`,
  });
  const p = new THREE.Points(g, m);
  p.frustumCulled = false;
  return p;
}
