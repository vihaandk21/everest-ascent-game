import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { canvasTexture, emissiveMat, glow } from './materials';
import { getTextures, lerp, smooth } from './noise';

export const WHEEL_R = 0.375;

interface WheelRig { steer: THREE.Group; spin: THREE.Group; spring: THREE.Object3D; front: boolean; x: number; z: number }

function table(z: number, keys: number[], vals: number[]) {
  if (z <= keys[0]) return vals[0];
  for (let i = 1; i < keys.length; i++)
    if (z <= keys[i]) return lerp(vals[i - 1], vals[i], (z - keys[i - 1]) / (keys[i] - keys[i - 1]));
  return vals[vals.length - 1];
}

function lowerBodyGeo() {
  const NZ = 180, NA = 96;
  const K = [-2.16, -2.04, -1.8, -1.3, -0.7, 0, 0.7, 1.3, 1.75, 2.04, 2.17];
  const W = [0.76, 0.87, 0.92, 0.945, 0.9, 0.89, 0.9, 0.945, 0.91, 0.83, 0.68];
  const T = [0.84, 0.95, 0.99, 0.98, 0.955, 0.945, 0.92, 0.875, 0.78, 0.68, 0.56];
  const B = [0.46, 0.36, 0.3, 0.25, 0.23, 0.23, 0.23, 0.25, 0.27, 0.3, 0.38];
  const pos: number[] = [], idx: number[] = [];
  const pw = (v: number) => Math.sign(v) * Math.pow(Math.abs(v), 2 / 5);
  for (let i = 0; i <= NZ; i++) {
    const z = lerp(K[0], K[K.length - 1], i / NZ);
    const w = table(z, K, W), top = table(z, K, T), bot = table(z, K, B);
    const mid = (top + bot) / 2, hh = (top - bot) / 2;
    for (let j = 0; j <= NA; j++) {
      const a = (j / NA) * Math.PI * 2;
      let x = w * pw(Math.cos(a)), y = mid + hh * pw(Math.sin(a));
      const u = (y - mid) / hh;
      x *= 1 - 0.09 * Math.max(0, u) ** 2 - 0.05 * Math.max(0, -u) ** 3;
      x *= 1 + 0.028 * Math.exp(-(((y - 0.69) / 0.045) ** 2)) - 0.02 * Math.exp(-(((y - 0.56) / 0.07) ** 2));
      for (const zw of [1.32, -1.32]) {
        const dz = z - zw;
        if (Math.abs(x) > 0.56 && Math.abs(dz) < 0.47) y = Math.max(y, Math.min(0.37 + Math.sqrt(0.47 ** 2 - dz * dz), top - 0.04));
      }
      // open the cabin tub
      if (z > -1.22 && z < 0.55 && Math.abs(x) < 0.74 && y > 0.75) y = 0.56;
      pos.push(x, y, z);
      if (i < NZ && j < NA) {
        const k = i * (NA + 1) + j, m = k + NA + 1;
        idx.push(k, k + 1, m, k + 1, m + 1, m);
      }
    }
  }
  // end caps
  for (const [i, dir] of [[0, -1], [NZ, 1]]) {
    const z = dir < 0 ? K[0] : K[K.length - 1];
    const c = pos.length / 3;
    pos.push(0, (table(z, K, T) + table(z, K, B)) / 2, z + dir * 0.02);
    for (let j = 0; j < NA; j++) {
      const a = i * (NA + 1) + j;
      if (dir < 0) idx.push(c, a + 1, a);
      else idx.push(c, a, a + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const CK = [-1.5, -1.08, -0.78, -0.25, 0.05, 0.8];
const CR = [0.96, 1.33, 1.43, 1.46, 1.42, 0.91];

function cabinGeo() {
  const NZ = 92, NA = 60;
  const pos: number[] = [];
  const paint: number[] = [], glass: number[] = [];
  const pw = (v: number) => Math.sign(v) * Math.pow(Math.abs(v), 0.46);
  for (let i = 0; i <= NZ; i++) {
    const z = lerp(CK[0], CK[CK.length - 1], i / NZ);
    const roof = table(z, CK, CR);
    for (let j = 0; j <= NA; j++) {
      const a = (j / NA) * Math.PI;
      const y = 0.88 + (roof - 0.88) * pw(Math.sin(a));
      const f = (y - 0.88) / Math.max(0.05, roof - 0.88);
      pos.push(pw(Math.cos(a)) * lerp(0.835, 0.66, f), y, z);
      if (i < NZ && j < NA) {
        const k = i * (NA + 1) + j, m = k + NA + 1;
        const u = (j + 0.5) / NA, side = Math.min(u, 1 - u), zc = z + 0.012;
        const isPaint =
          (zc > -0.82 && zc < 0.06 && side > 0.22) ||
          (zc >= 0.06 && side > 0.2 && side < 0.27) ||
          (zc <= -0.82 && side > 0.19 && side < 0.29) ||
          (zc < -1.0 && side <= 0.19) ||
          (zc > -0.47 && zc < -0.36 && side < 0.27) ||
          (zc > -0.82 && zc < 0.06 && side > 0.19) ||
          zc > 0.76 || side < 0.025;
        (isPaint ? paint : glass).push(k, k + 1, m, k + 1, m + 1, m);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex([...paint, ...glass]);
  g.addGroup(0, paint.length, 0);
  g.addGroup(paint.length, glass.length, 1);
  g.computeVertexNormals();
  return g;
}

export class Car {
  root = new THREE.Group();
  body = new THREE.Group();
  wheels: WheelRig[] = [];
  private headGlows: THREE.Mesh[] = [];
  private tailGlows: THREE.Mesh[] = [];
  private brakeGlows: THREE.Mesh[] = [];
  private reverseGlows: THREE.Mesh[] = [];
  private flames: THREE.Mesh[] = [];
  private spots: THREE.SpotLight[] = [];
  private steeringWheel!: THREE.Object3D;
  headlights = true;

  constructor() {
    const paint = new THREE.MeshPhysicalMaterial({
      color: 0xffffff, metalness: 0.55, roughness: 0.34, clearcoat: 1, clearcoatRoughness: 0.035,
      envMapIntensity: 1.25, side: THREE.DoubleSide,
    });
    const noise = getTextures().noise;
    paint.onBeforeCompile = (sh) => {
      sh.uniforms.tNoise = { value: noise };
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vP;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvP = position;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vP;\nuniform sampler2D tNoise;')
        .replace('#include <color_fragment>', `#include <color_fragment>
          {
            float ax = abs(vP.x);
            vec3 c = vec3(0.34, 0.008, 0.012);
            float stripe = step(0.09, ax) * step(ax, 0.27) * step(0.9, vP.y);
            c = mix(c, vec3(0.82, 0.83, 0.85), stripe);
            float sweep = vP.y - (0.56 + vP.z * -0.085);
            float side = step(0.6, ax) * step(vP.y, 0.92);
            c = mix(c, vec3(0.82, 0.83, 0.85), side * step(0.0, sweep) * step(sweep, 0.085));
            c = mix(c, vec3(0.012, 0.025, 0.09), side * step(sweep, 0.0));
            c = mix(c, vec3(0.012), step(vP.y, 0.37));
            float dust = smoothstep(0.75, 0.28, vP.y) * texture2D(tNoise, vec2(vP.z, vP.y) * 0.6).g;
            c = mix(c, vec3(0.17, 0.12, 0.08), dust * 0.55);
            diffuseColor.rgb = c;
          }`)
        .replace('#include <roughnessmap_fragment>', `
          float roughnessFactor = roughness + (texture2D(tNoise, vP.xz * 9.0 + vP.y * 7.0).b - 0.5) * 0.22
            + smoothstep(0.65, 0.3, vP.y) * 0.3;`);
    };
    const std = (color: number, roughness: number, metalness = 0, env = 1) =>
      new THREE.MeshStandardMaterial({ color, roughness, metalness, envMapIntensity: env });
    const glass = new THREE.MeshPhysicalMaterial({
      color: 0x0a141c, roughness: 0.03, metalness: 0.2, transparent: true, opacity: 0.5,
      envMapIntensity: 2, side: THREE.DoubleSide, clearcoat: 1,
    });
    const plastic = std(0x0d0e10, 0.62, 0.1, 0.6);
    const rubber = std(0x0b0b0c, 0.95, 0, 0.25);
    const chrome = std(0xb8bcc2, 0.28, 0.9, 1);
    const metal = std(0x44474c, 0.45, 0.8, 0.8);
    const gold = std(0xa8792a, 0.34, 0.85, 1);
    const seat = std(0x17181c, 0.85);
    const redPart = std(0xb01616, 0.4, 0.4);

    const add = (
      geo: THREE.BufferGeometry, mat: THREE.Material | THREE.Material[], x = 0, y = 0, z = 0,
      parent: THREE.Object3D = this.body,
    ) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.castShadow = true;
      m.receiveShadow = true;
      parent.add(m);
      return m;
    };
    const box = (w: number, h: number, d: number, r = 0) => {
      if (!r) return new THREE.BoxGeometry(w, h, d);
      const s = new THREE.Shape();
      s.moveTo(-w / 2 + r, -h / 2);
      s.lineTo(w / 2 - r, -h / 2); s.quadraticCurveTo(w / 2, -h / 2, w / 2, -h / 2 + r);
      s.lineTo(w / 2, h / 2 - r); s.quadraticCurveTo(w / 2, h / 2, w / 2 - r, h / 2);
      s.lineTo(-w / 2 + r, h / 2); s.quadraticCurveTo(-w / 2, h / 2, -w / 2, h / 2 - r);
      s.lineTo(-w / 2, -h / 2 + r); s.quadraticCurveTo(-w / 2, -h / 2, -w / 2 + r, -h / 2);
      const bevel = Math.min(r, d / 3) * 0.6;
      return new THREE.ExtrudeGeometry(s, { depth: d - bevel * 2, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelOffset: -bevel, bevelSegments: 3, curveSegments: 8 }).translate(0, 0, -d / 2 + bevel);
    };
    const tube = (pts: number[][], r: number, mat: THREE.Material, parent: THREE.Object3D = this.body) => {
      const c = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...(p as [number, number, number]))), false, 'catmullrom', 0.15);
      return add(new THREE.TubeGeometry(c, pts.length * 10, r, 8), mat, 0, 0, 0, parent);
    };

    add(lowerBodyGeo(), paint);
    add(cabinGeo(), [paint, glass]);
    // underbody, skid plate and floor
    add(box(1.35, 0.14, 3.0, 0.04), plastic, 0, 0.3, 0);
    add(box(1.2, 0.04, 0.55), metal, 0, 0.27, 1.85).rotation.x = -0.18;
    add(box(1.46, 0.03, 1.75), plastic, 0, 0.565, -0.33);

    for (const side of [-1, 1]) {
      // fender flares
      for (const z of [1.32, -1.32]) {
        const flare = new THREE.TorusGeometry(0.475, 0.052, 10, 40, Math.PI * 0.94);
        flare.scale(1, 1, 2.1);
        add(flare, plastic, side * 0.89, 0.37, z).rotation.set(0, Math.PI / 2, 0);
        // mud flaps
        add(box(0.3, 0.32, 0.025), rubber, side * 0.8, 0.27, z - 0.49);
      }
      add(box(0.12, 0.13, 1.6, 0.04), plastic, side * 0.87, 0.31, 0);
      // door seams and handles
      tube([[side * 0.9, 0.92, 0.55], [side * 0.908, 0.6, 0.58], [side * 0.91, 0.36, 0.52]], 0.007, plastic);
      tube([[side * 0.9, 0.93, -0.45], [side * 0.906, 0.6, -0.45], [side * 0.9, 0.36, -0.5]], 0.007, plastic);
      add(box(0.02, 0.035, 0.16, 0.008), chrome, side * 0.905, 0.79, -0.3);
      // mirrors
      tube([[side * 0.8, 0.96, 0.58], [side * 0.99, 1.02, 0.55]], 0.026, plastic);
      add(box(0.24, 0.15, 0.13, 0.05), paint, side * 1.05, 1.06, 0.55);
      add(box(0.2, 0.11, 0.01), chrome, side * 1.05, 1.06, 0.48);
      // headlights
      add(box(0.38, 0.17, 0.12, 0.05), plastic, side * 0.52, 0.61, 2.1).rotation.y = side * 0.22;
      const hl = glow(add(new THREE.SphereGeometry(0.075, 24, 16), emissiveMat(0xfff1d0, 5), side * 0.56, 0.62, 2.15), 0xfff1d0, 7);
      hl.scale.set(1.5, 0.75, 0.6);
      add(new THREE.TorusGeometry(0.075, 0.012, 8, 28), chrome, side * 0.56, 0.62, 2.18).scale.set(1.5, 0.75, 1);
      const drl = glow(add(box(0.24, 0.018, 0.02), emissiveMat(0xbfe0ff, 2), side * 0.54, 0.695, 2.15), 0xbfe0ff, 2);
      this.headGlows.push(hl, drl);
      // tail / brake / reverse lights
      add(box(0.42, 0.16, 0.06, 0.04), plastic, side * 0.55, 0.74, -2.15);
      const tail = glow(add(box(0.34, 0.05, 0.04, 0.015), emissiveMat(0xff1008, 1.4), side * 0.56, 0.775, -2.185), 0xff1008, 1.2);
      this.tailGlows.push(tail);
      const brake = glow(add(box(0.22, 0.05, 0.04, 0.015), emissiveMat(0xff0a05, 0.2), side * 0.57, 0.71, -2.185), 0xff0a05, 0);
      this.brakeGlows.push(brake);
      const rev = glow(add(box(0.08, 0.05, 0.04), emissiveMat(0xffffff, 0.05), side * 0.4, 0.71, -2.185), 0xffffff, 0);
      this.reverseGlows.push(rev);
      // exhaust tips and flames
      add(new THREE.CylinderGeometry(0.075, 0.075, 0.3, 20, 1, true), chrome, side * 0.42, 0.37, -2.12).rotation.x = Math.PI / 2;
      add(new THREE.CircleGeometry(0.065, 20), rubber, side * 0.42, 0.37, -2.2).rotation.y = Math.PI;
      const flame = add(new THREE.ConeGeometry(0.07, 0.5, 14, 1, true).rotateX(-Math.PI / 2).translate(0, 0, -0.25), new THREE.MeshBasicMaterial({ color: 0xff8a28, transparent: true, opacity: 0.75, blending: THREE.AdditiveBlending, depthWrite: false }), side * 0.42, 0.37, -2.24);
      flame.castShadow = false;
      glow(flame, 0xff7a20, 6);
      flame.visible = false;
      this.flames.push(flame);
      // wing uprights
      add(box(0.045, 0.3, 0.2, 0.012), plastic, side * 0.52, 1.12, -1.95);
      add(box(0.03, 0.2, 0.4, 0.008), paint, side * 0.86, 1.27, -2.0);
      // rally lamps on the bumper bar
      for (const x of [0.13, 0.36]) {
        add(new THREE.CylinderGeometry(0.095, 0.075, 0.1, 24), plastic, side * x, 0.79, 2.02).rotation.x = Math.PI / 2;
        add(new THREE.TorusGeometry(0.086, 0.012, 8, 28), chrome, side * x, 0.79, 2.075);
        const lamp = glow(add(new THREE.CircleGeometry(0.078, 24), emissiveMat(0xffe3a8, 3), side * x, 0.79, 2.076), 0xffe3a8, 4);
        this.headGlows.push(lamp);
      }
      const spot = new THREE.SpotLight(0xffe8c4, 160, 55, 0.48, 0.6, 1.6);
      spot.position.set(side * 0.55, 0.65, 2.2);
      spot.target.position.set(side * 1.1, 0, 16);
      this.body.add(spot, spot.target);
      this.spots.push(spot);
    }
    // grille, intake, splitter, diffuser
    add(box(0.55, 0.14, 0.08, 0.03), plastic, 0, 0.6, 2.15);
    for (let i = 0; i < 4; i++) add(box(0.5, 0.008, 0.02), chrome, 0, 0.56 + i * 0.028, 2.2);
    add(box(1.0, 0.15, 0.1, 0.05), plastic, 0, 0.43, 2.14);
    add(box(1.68, 0.045, 0.3, 0.015), plastic, 0, 0.29, 2.08);
    add(box(1.4, 0.16, 0.2, 0.04), plastic, 0, 0.34, -2.04);
    for (let i = -3; i <= 3; i++) add(box(0.015, 0.14, 0.28), metal, i * 0.16, 0.28, -2.05);
    // rear wing
    const wing = add(box(1.74, 0.045, 0.4, 0.018), paint, 0, 1.28, -2.0);
    wing.rotation.x = -0.1;
    glow(add(box(0.3, 0.03, 0.03), emissiveMat(0xff0a05, 0.3), 0, 1.29, -2.21), 0xff0a05, 0);
    this.brakeGlows.push(this.body.children[this.body.children.length - 1] as THREE.Mesh);
    // roof scoop, antenna, hood vents, wipers
    add(box(0.42, 0.09, 0.34, 0.035), paint, 0, 1.49, -0.25);
    add(box(0.34, 0.05, 0.02), rubber, 0, 1.495, -0.075);
    tube([[0.4, 1.42, -0.7], [0.42, 1.9, -0.95]], 0.006, plastic);
    for (const x of [-0.45, 0.45]) {
      for (let i = 0; i < 3; i++) add(box(0.25, 0.014, 0.035), rubber, x, 0.905 - i * 0.008, 1.02 + i * 0.09);
      tube([[x * 0.2, 0.95, 0.79], [x * 1.1, 1.06, 0.62]], 0.008, plastic);
    }
    // number plates
    const plate = canvasTexture(256, 72, (c) => {
      c.fillStyle = '#efece2'; c.fillRect(0, 0, 256, 72);
      c.fillStyle = '#111'; c.font = '800 46px monospace'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText('EVR·8849', 128, 40);
    });
    const plateMat = new THREE.MeshStandardMaterial({ map: plate, roughness: 0.4 });
    add(new THREE.PlaneGeometry(0.5, 0.14), plateMat, 0, 0.56, -2.19).rotation.y = Math.PI;
    add(new THREE.PlaneGeometry(0.44, 0.12), plateMat, 0, 0.43, 2.196);

    // interior: seats, driver, dash, wheel, roll cage
    for (const x of [0.34, -0.34]) {
      add(box(0.44, 0.14, 0.44, 0.05), seat, x, 0.64, -0.38);
      add(box(0.42, 0.55, 0.12, 0.08), seat, x, 0.92, -0.63).rotation.x = -0.16;
      add(box(0.22, 0.17, 0.09, 0.05), seat, x, 1.24, -0.7);
      add(box(0.05, 0.5, 0.02), redPart, x - 0.09, 0.93, -0.555).rotation.x = -0.16;
      add(box(0.05, 0.5, 0.02), redPart, x + 0.09, 0.93, -0.555).rotation.x = -0.16;
    }
    // driver sits on the left (+x)
    add(new THREE.CapsuleGeometry(0.17, 0.28, 6, 16), std(0x1c2f52, 0.8), 0.34, 0.91, -0.45).rotation.x = -0.14;
    add(new THREE.SphereGeometry(0.135, 28, 20), std(0xe6e4dd, 0.25, 0.2), 0.34, 1.23, -0.43);
    add(new THREE.SphereGeometry(0.137, 28, 12, -0.9 + Math.PI / 2, 1.8, 1.2, 0.55), std(0x05080c, 0.08, 0.7), 0.34, 1.23, -0.43);
    tube([[0.47, 1.02, -0.45], [0.55, 0.86, -0.18], [0.45, 0.97, 0.09]], 0.045, std(0x1c2f52, 0.8));
    tube([[0.21, 1.02, -0.45], [0.13, 0.86, -0.18], [0.23, 0.97, 0.09]], 0.045, std(0x1c2f52, 0.8));
    add(box(1.48, 0.16, 0.3, 0.06), plastic, 0, 0.88, 0.37);
    for (let i = 0; i < 5; i++) {
      const c = [0x38e0ff, 0x38e0ff, 0xffa528, 0x49ff7a, 0xff3020][i];
      glow(add(box(0.06, 0.025, 0.01), emissiveMat(c, 2), 0.46 - i * 0.075 - (i > 2 ? 0.14 : 0), 0.93, 0.215), c, 1.6);
    }
    const sw = new THREE.Group();
    sw.position.set(0.34, 0.95, 0.14);
    add(new THREE.TorusGeometry(0.15, 0.022, 10, 32), rubber, 0, 0, 0, sw);
    add(box(0.28, 0.03, 0.02), metal, 0, 0, 0, sw);
    add(box(0.03, 0.14, 0.02), metal, 0, -0.07, 0, sw);
    sw.rotation.x = 0.25;
    this.body.add(sw);
    this.steeringWheel = sw;
    for (const x of [0.66, -0.66]) tube([[x, 0.58, 0.5], [x * 0.96, 0.96, 0.6], [x * 0.84, 1.37, -0.08], [x * 0.84, 1.38, -0.72], [x, 0.9, -1.15]], 0.026, metal);
    tube([[0.56, 1.37, -0.72], [-0.56, 1.37, -0.72]], 0.026, metal);
    tube([[0.62, 0.62, -0.78], [-0.56, 1.34, -0.74]], 0.022, metal);

    this.buildWheels(rubber, gold, metal, chrome, redPart);

    // soft contact shadow / ambient occlusion patch under the car
    const blob = canvasTexture(128, 256, (c) => {
      c.filter = 'blur(13px)';
      c.fillStyle = 'rgba(0,0,0,0.75)';
      c.beginPath(); c.roundRect(28, 30, 72, 196, 24); c.fill();
      c.filter = 'blur(7px)';
      for (const x of [33, 95]) for (const y of [62, 194]) { c.beginPath(); c.ellipse(x, y, 12, 24, 0, 0, 7); c.fill(); }
    });
    const ao = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 5.4).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: blob, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    ao.position.y = 0.035;
    ao.renderOrder = 1;
    ao.name = 'contact';
    this.root.add(ao, this.body);
  }

  private buildWheels(rubber: THREE.Material, rimMat: THREE.Material, metal: THREE.Material, chrome: THREE.Material, red: THREE.Material) {
    const prof = [[0.255, -0.12], [0.31, -0.142], [0.348, -0.132], [0.366, -0.1], [0.368, 0], [0.366, 0.1], [0.348, 0.132], [0.31, 0.142], [0.255, 0.12]]
      .map(([r, y]) => new THREE.Vector2(r, y));
    const tireParts: THREE.BufferGeometry[] = [new THREE.LatheGeometry(prof, 72).toNonIndexed()];
    for (let i = 0; i < 44; i++) {
      const a = (i / 44) * Math.PI * 2;
      for (let k = -1; k <= 1; k++) {
        const b = new THREE.BoxGeometry(0.018, 0.064, 0.034).toNonIndexed();
        b.rotateX(k * 0.5);
        b.translate(0.367, k * 0.078, 0);
        b.rotateY(a + Math.abs(k) * 0.07);
        tireParts.push(b);
      }
    }
    for (const y of [-0.141, 0.141]) tireParts.push(new THREE.TorusGeometry(0.305, 0.006, 6, 64).rotateX(Math.PI / 2).translate(0, y, 0).toNonIndexed());
    const tire = mergeGeometries(tireParts).rotateZ(Math.PI / 2);

    const barrelP = [[0.262, -0.12], [0.235, -0.1], [0.23, 0.08], [0.262, 0.12]].map(([r, y]) => new THREE.Vector2(r, y));
    const rimParts: THREE.BufferGeometry[] = [new THREE.LatheGeometry(barrelP, 48).toNonIndexed()];
    for (const side of [-1, 1]) {
      rimParts.push(new THREE.TorusGeometry(0.25, 0.014, 8, 48).rotateX(Math.PI / 2).translate(0, side * 0.118, 0).toNonIndexed());
      for (let i = 0; i < 6; i++)
        for (const off of [-0.11, 0.11]) {
          const sp = new THREE.BoxGeometry(0.21, 0.03, 0.028).toNonIndexed();
          sp.translate(0.145, 0, 0);
          sp.rotateY((i / 6) * Math.PI * 2 + off);
          sp.translate(0, side * 0.095, 0);
          rimParts.push(sp);
        }
      rimParts.push(new THREE.CylinderGeometry(0.075, 0.085, 0.04, 24).translate(0, side * 0.1, 0).toNonIndexed());
    }
    const rim = mergeGeometries(rimParts).rotateZ(Math.PI / 2);
    const nutParts: THREE.BufferGeometry[] = [];
    for (const side of [-1, 1])
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2;
        nutParts.push(new THREE.CylinderGeometry(0.012, 0.012, 0.03, 8).translate(Math.cos(a) * 0.05, side * 0.128, Math.sin(a) * 0.05));
      }
    const nuts = mergeGeometries(nutParts).rotateZ(Math.PI / 2);
    const disc = new THREE.CylinderGeometry(0.2, 0.2, 0.035, 40).rotateZ(Math.PI / 2);

    for (const [x, z] of [[0.84, 1.32], [-0.84, 1.32], [0.84, -1.32], [-0.84, -1.32]]) {
      const steer = new THREE.Group(), spin = new THREE.Group();
      steer.position.set(x, WHEEL_R, z);
      for (const [g, m] of [[tire, rubber], [rim, rimMat], [nuts, chrome], [disc, metal]] as const) {
        const mesh = new THREE.Mesh(g, m);
        mesh.castShadow = mesh.receiveShadow = true;
        spin.add(mesh);
      }
      const caliper = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.13, 0.09), red);
      caliper.position.set(-Math.sign(x) * 0.01, 0.08, -0.17);
      steer.add(spin, caliper);
      this.root.add(steer);
      // suspension: control arms and a coil spring
      const sx = Math.sign(x);
      for (const dz of [-0.2, 0.2]) {
        const a = new THREE.Vector3(sx * 0.4, 0.36, z + dz), b = new THREE.Vector3(x - sx * 0.14, 0.3, z);
        const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, a.distanceTo(b), 8), metal);
        arm.position.copy(a).add(b).multiplyScalar(0.5);
        arm.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
        this.root.add(arm);
      }
      const coil = new THREE.CatmullRomCurve3(Array.from({ length: 80 }, (_, i) => {
        const t = i / 79;
        return new THREE.Vector3(Math.cos(t * Math.PI * 12) * 0.065, t * 0.42, Math.sin(t * Math.PI * 12) * 0.065);
      }));
      const spring = new THREE.Group();
      spring.add(new THREE.Mesh(new THREE.TubeGeometry(coil, 160, 0.014, 6), red));
      const damper = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.42, 10), chrome);
      damper.position.y = 0.21;
      spring.add(damper);
      spring.position.set(x - sx * 0.23, 0.33, z);
      spring.rotation.z = sx * 0.2;
      this.root.add(spring);
      this.wheels.push({ steer, spin, spring, front: z > 0, x, z });
    }
  }

  private setGlow(list: THREE.Mesh[], emissive: number, bloom: number) {
    for (const m of list) {
      (m.material as THREE.MeshStandardMaterial).emissiveIntensity = emissive;
      m.userData.glow.intensity = bloom;
    }
  }

  animate(o: { spin: number; steer: number; braking: boolean; reversing: boolean; pitch: number; roll: number; bob: number; flame: number; time: number }) {
    for (const w of this.wheels) {
      w.spin.rotation.x += o.spin;
      if (w.front) w.steer.rotation.y = o.steer;
      const comp = o.bob + w.z * o.pitch - w.x * o.roll;
      w.spring.scale.y = 1 + comp * 0.8;
    }
    this.steeringWheel.rotation.z = -o.steer * 3;
    this.body.position.y = o.bob;
    this.body.rotation.set(o.pitch, 0, o.roll);
    this.setGlow(this.brakeGlows, o.braking ? 6 : 0.15, o.braking ? 5 : 0);
    this.setGlow(this.reverseGlows, o.reversing ? 3 : 0.05, o.reversing ? 2 : 0);
    this.setGlow(this.headGlows, this.headlights ? 4 : 0.05, this.headlights ? 4.5 : 0);
    this.setGlow(this.tailGlows, this.headlights ? 2 : 0.35, this.headlights ? 1.6 : 0);
    for (const s of this.spots) s.intensity = this.headlights ? 160 : 0;
    const f = smooth(0, 0.05, o.flame);
    this.flames.forEach((m, i) => {
      m.visible = f > 0;
      m.scale.set(1, 1, 0.5 + Math.abs(Math.sin(o.time * 61 + i * 2)) * 1.1);
    });
  }
}
