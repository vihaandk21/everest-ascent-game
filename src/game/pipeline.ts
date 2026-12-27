import * as THREE from 'three';
import { SUN_DIR, shared } from './materials';
import { getTextures } from './noise';

export type Quality = 'low' | 'medium' | 'high';

export const QUALITY = {
  low: { pr: 0.7, msaa: 0, shadow: 1024, ao: 0, refl: 0, blur: 0, rays: 0, fogSteps: 3 },
  medium: { pr: 1, msaa: 2, shadow: 2048, ao: 10, refl: 0.35, blur: 7, rays: 28, fogSteps: 5 },
  high: { pr: 1.5, msaa: 4, shadow: 4096, ao: 18, refl: 0.5, blur: 11, rays: 44, fogSteps: 9 },
};

const VERT = `varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

function pass(fragmentShader: string, uniforms: Record<string, THREE.IUniform>, defines: Record<string, number> = {}) {
  return new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader, uniforms, defines, depthTest: false, depthWrite: false });
}
const rt = (opts: THREE.RenderTargetOptions = {}) =>
  new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false, ...opts });
const U = (value: unknown = null) => ({ value }) as THREE.IUniform;

export class Pipeline {
  private quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  private qScene = new THREE.Scene();
  private qCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private sceneRT!: THREE.WebGLRenderTarget;
  private aoRT = rt();
  private raysRT = rt();
  private compRT = rt();
  private glowRT = rt({ depthBuffer: true });
  private mips = [rt(), rt(), rt(), rt(), rt()];
  private reflRT = rt({ depthBuffer: true, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
  private mirror = new THREE.PerspectiveCamera();
  private glowMeshes: THREE.Mesh[] = [];
  private prevViewProj = new THREE.Matrix4();
  private hasPrev = false;
  quality: Quality = 'medium';
  private w = 1;
  private h = 1;

  private ao!: THREE.ShaderMaterial;
  private rays!: THREE.ShaderMaterial;
  private comp!: THREE.ShaderMaterial;
  private down: THREE.ShaderMaterial;
  private up: THREE.ShaderMaterial;
  private final!: THREE.ShaderMaterial;
  private glowRes = new THREE.Vector2();

  constructor(private renderer: THREE.WebGLRenderer, private scene: THREE.Scene) {
    this.qScene.add(this.quad);
    this.quad.frustumCulled = false;
    this.down = pass(`uniform sampler2D tSrc; uniform vec2 uTexel; varying vec2 vUv;
      void main() {
        vec3 c = texture2D(tSrc, vUv).rgb * 0.25;
        c += (texture2D(tSrc, vUv + uTexel).rgb + texture2D(tSrc, vUv - uTexel).rgb
          + texture2D(tSrc, vUv + uTexel * vec2(1.0, -1.0)).rgb + texture2D(tSrc, vUv - uTexel * vec2(1.0, -1.0)).rgb) * 0.1875;
        gl_FragColor = vec4(c, 1.0);
      }`, { tSrc: U(), uTexel: U(new THREE.Vector2()) });
    this.up = this.down.clone();
    this.up.blending = THREE.AdditiveBlending;
    this.up.transparent = true;
  }

  private buildPasses() {
    const q = QUALITY[this.quality];
    [this.ao, this.rays, this.comp, this.final].forEach((m) => m?.dispose());
    this.ao = pass(/* glsl */ `
      uniform sampler2D tDepth; uniform mat4 uInvProj, uProj; uniform vec2 uTexel; varying vec2 vUv;
      vec3 viewPos(vec2 uv) {
        vec4 p = uInvProj * vec4(uv * 2.0 - 1.0, texture2D(tDepth, uv).x * 2.0 - 1.0, 1.0);
        return p.xyz / p.w;
      }
      void main() {
        float d = texture2D(tDepth, vUv).x;
        vec3 p = viewPos(vUv);
        if (d >= 0.99999 || -p.z > 130.0) { gl_FragColor = vec4(1.0); return; }
        vec3 r = viewPos(vUv + vec2(uTexel.x, 0.0)) - p, l = p - viewPos(vUv - vec2(uTexel.x, 0.0));
        vec3 t = viewPos(vUv + vec2(0.0, uTexel.y)) - p, b = p - viewPos(vUv - vec2(0.0, uTexel.y));
        vec3 n = normalize(cross(abs(r.z) < abs(l.z) ? r : l, abs(t.z) < abs(b.z) ? t : b));
        float rad = 1.25;
        float scr = min(0.16, rad * uProj[1][1] * 0.5 / -p.z);
        float rnd = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        float occ = 0.0;
        for (int i = 0; i < SAMPLES; i++) {
          float f = (float(i) + rnd) / float(SAMPLES);
          float a = float(i) * 2.39996 + rnd * 6.2831;
          vec2 o = vec2(cos(a) * uTexel.x / uTexel.y, sin(a)) * scr * sqrt(f);
          vec3 v = viewPos(vUv + o) - p;
          float len = length(v);
          occ += max(0.0, dot(n, v) / (len + 1e-4) - 0.08) * smoothstep(rad * 1.7, rad * 0.35, len);
        }
        float ao = clamp(1.0 - occ / float(SAMPLES) * 2.6, 0.18, 1.0);
        gl_FragColor = vec4(mix(ao, 1.0, smoothstep(80.0, 130.0, -p.z)));
      }`, { tDepth: U(), uInvProj: U(new THREE.Matrix4()), uProj: U(new THREE.Matrix4()), uTexel: U(new THREE.Vector2()) },
      { SAMPLES: Math.max(1, q.ao) });

    this.rays = pass(/* glsl */ `
      uniform sampler2D tDepth, tColor; uniform vec2 uSunUv; uniform float uAspect; varying vec2 vUv;
      void main() {
        vec2 step_ = (uSunUv - vUv) / float(SAMPLES);
        float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        vec2 uv = vUv + step_ * n;
        float w = 1.0; vec3 acc = vec3(0.0);
        for (int i = 0; i < SAMPLES; i++) {
          if (uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0) {
            float sky = step(0.999999, texture2D(tDepth, uv).x);
            vec2 d = (uv - uSunUv) * vec2(uAspect, 1.0);
            acc += sky * min(texture2D(tColor, uv).rgb, vec3(5.0)) * smoothstep(0.75, 0.0, length(d)) * w;
          }
          w *= 0.975; uv += step_;
        }
        gl_FragColor = vec4(acc / float(SAMPLES), 1.0);
      }`, { tDepth: U(), tColor: U(), uSunUv: U(new THREE.Vector2()), uAspect: U(1) },
      { SAMPLES: Math.max(1, q.rays) });

    this.comp = pass(/* glsl */ `
      uniform sampler2D tColor, tDepth, tAO, tRays, tNoise;
      uniform mat4 uInvViewProj, uCarInv;
      uniform vec3 uCam, uSun;
      uniform float uTime, uBase, uRays, uUseAO;
      uniform vec2 uAoTexel;
      varying vec2 vUv;
      void main() {
        vec3 col = texture2D(tColor, vUv).rgb;
        float d = texture2D(tDepth, vUv).x;
        vec4 wp = uInvViewProj * vec4(vUv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
        vec3 world = wp.xyz / wp.w;
        vec3 ray = world - uCam;
        float dist = length(ray);
        vec3 dir = ray / dist;
        float sd = max(dot(dir, uSun), 0.0);
        float car = 0.0;
        if (d < 0.99999) {
          if (uUseAO > 0.5) {
            float ao = 0.0, tw = 0.0;
            for (int x = -1; x <= 2; x++) for (int y = -1; y <= 2; y++) {
              vec2 uv = vUv + (vec2(x, y) - 0.5) * uAoTexel;
              float w = 1.0 / (0.0000015 + abs(texture2D(tDepth, uv).x - d));
              ao += texture2D(tAO, uv).r * w; tw += w;
            }
            col *= ao / tw;
          }
          vec3 lp = (uCarInv * vec4(world, 1.0)).xyz;
          car = step(abs(lp.x), 1.3) * step(0.07, lp.y) * step(lp.y, 2.0) * step(abs(lp.z), 2.45);

          // exponential height fog with drifting cloud banks in the valleys
          float b = 0.017;
          float k = dir.y * b * dist;
          float integ = abs(k) > 0.001 ? (1.0 - exp(-clamp(k, -12.0, 60.0))) / (dir.y * b) : dist;
          float tau = 0.0032 * exp(-clamp((uCam.y - uBase) * b, -3.0, 8.0)) * integ;
          float banks = 0.0;
          float reach = min(dist, 2600.0);
          float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
          for (int i = 0; i < STEPS; i++) {
            float t = reach * (float(i) + 0.35 + jit * 0.3) / float(STEPS);
            vec3 p = uCam + dir * t;
            float n = texture2D(tNoise, p.xz / 1100.0 + vec2(uTime * 0.0022, 0.0)).r;
            banks += smoothstep(0.42, 0.78, n) * exp(-max(0.0, p.y - (uBase - 25.0)) / 34.0);
          }
          tau += banks / float(STEPS) * reach * 0.0016 * smoothstep(20.0, 220.0, dist);
          float amt = 1.0 - exp(-max(tau, 0.0));
          float haze = 1.0 - exp(-dist * 0.000052);
          amt = 1.0 - (1.0 - amt) * (1.0 - haze);
          // never swallow the distant peaks completely
          float cap = mix(0.96, 0.62, smoothstep(120.0, 900.0, world.y));
          amt = min(amt, cap);
          vec3 cool = vec3(0.23, 0.35, 0.58);
          vec3 warm = vec3(0.86, 0.56, 0.34);
          vec3 fogCol = mix(cool, warm, pow(sd, 4.0) * 0.85 + pow(sd, 24.0) * 0.15);
          fogCol = mix(fogCol, vec3(0.55, 0.66, 0.84), smoothstep(-0.05, 0.25, dir.y) * 0.5);
          col = mix(col, fogCol, amt);
        }
        vec2 rt = uAoTexel * 2.5;
        vec3 shafts = (texture2D(tRays, vUv + rt).rgb + texture2D(tRays, vUv - rt).rgb
          + texture2D(tRays, vUv + vec2(rt.x, -rt.y)).rgb + texture2D(tRays, vUv - vec2(rt.x, -rt.y)).rgb) * 0.25;
        col += shafts * vec3(1.0, 0.72, 0.45) * uRays;
        gl_FragColor = vec4(col, car);
      }`, {
      tColor: U(), tDepth: U(), tAO: U(), tRays: U(), tNoise: U(getTextures().noise),
      uInvViewProj: U(new THREE.Matrix4()), uCarInv: U(new THREE.Matrix4()), uCam: U(new THREE.Vector3()),
      uSun: U(SUN_DIR), uTime: shared.uTime, uBase: U(0), uRays: U(0), uUseAO: U(0), uAoTexel: U(new THREE.Vector2()),
    }, { STEPS: q.fogSteps });

    this.final = pass(/* glsl */ `
      uniform sampler2D tColor, tDepth, tBloom;
      uniform mat4 uInvViewProj, uPrevViewProj;
      uniform float uBlur, uTime, uExposure;
      varying vec2 vUv;
      vec3 RRTAndODTFit(vec3 v) {
        vec3 a = v * (v + 0.0245786) - 0.000090537;
        vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
        return a / b;
      }
      vec3 aces(vec3 c) {
        const mat3 I = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
        const mat3 O = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
        return clamp(O * RRTAndODTFit(I * c), 0.0, 1.0);
      }
      void main() {
        vec4 src = texture2D(tColor, vUv);
        vec3 col = src.rgb;
        #if SAMPLES > 0
        if (uBlur > 0.001 && src.a < 0.5) {
          float d = texture2D(tDepth, vUv).x;
          vec4 wp = uInvViewProj * vec4(vUv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
          vec4 pc = uPrevViewProj * vec4(wp.xyz / wp.w, 1.0);
          vec2 vel = (vUv - (pc.xy / pc.w * 0.5 + 0.5)) * uBlur;
          // radial component keeps speed readable ahead of the car
          vec2 rad = vUv - vec2(0.5, 0.55);
          vel += rad * smoothstep(0.18, 0.7, length(rad)) * uBlur * 0.035;
          float len = length(vel);
          if (len > 0.04) vel *= 0.04 / len;
          float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
          float tw = 1.0;
          for (int i = 0; i < SAMPLES; i++) {
            float t = (float(i) + 0.5 + n) / float(SAMPLES) - 0.5;
            vec4 s = texture2D(tColor, clamp(vUv + vel * t, 0.001, 0.999));
            float w = 1.0 - step(0.5, s.a);
            col += s.rgb * w; tw += w;
          }
          col /= tw;
        }
        #endif
        col += texture2D(tBloom, vUv).rgb * 0.32;
        col = aces(col * uExposure / 0.6);
        col = mix(pow(col, vec3(1.0 / 2.4)) * 1.055 - 0.055, col * 12.92, step(col, vec3(0.0031308)));
        vec2 v = vUv - 0.5;
        col *= 1.0 - dot(v, v) * 0.32;
        col += (fract(sin(dot(gl_FragCoord.xy + fract(uTime) * 61.0, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 120.0;
        gl_FragColor = vec4(col, 1.0);
      }`, {
      tColor: U(), tDepth: U(), tBloom: U(), uInvViewProj: U(new THREE.Matrix4()), uPrevViewProj: U(new THREE.Matrix4()),
      uBlur: U(0), uTime: shared.uTime, uExposure: U(0.95),
    }, { SAMPLES: q.blur });
  }

  collectGlow() {
    this.glowMeshes = [];
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !m.userData.glow) return;
      this.glowMeshes.push(m);
      const additive = (m.material as THREE.Material).blending === THREE.AdditiveBlending;
      m.userData.glowMat = new THREE.ShaderMaterial({
        transparent: additive, depthWrite: !additive, side: THREE.DoubleSide,
        uniforms: { uColor: U(new THREE.Color()), tDepth: U(), uRes: { value: this.glowRes } },
        vertexShader: `void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: `uniform vec3 uColor; uniform sampler2D tDepth; uniform vec2 uRes;
          void main() {
            if (gl_FragCoord.z > texture2D(tDepth, gl_FragCoord.xy / uRes).x + 0.000035) discard;
            gl_FragColor = vec4(uColor, 1.0);
          }`,
      });
    });
  }

  setSize(width: number, height: number, quality: Quality) {
    const q = QUALITY[quality];
    const changed = quality !== this.quality || !this.final;
    this.quality = quality;
    const pr = quality === 'high' ? Math.min(window.devicePixelRatio, q.pr) : q.pr;
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(width, height);
    this.w = Math.max(4, Math.floor(width * pr));
    this.h = Math.max(4, Math.floor(height * pr));
    const half = [Math.max(2, this.w >> 1), Math.max(2, this.h >> 1)];
    if (changed || !this.sceneRT) {
      this.sceneRT?.dispose();
      this.sceneRT = new THREE.WebGLRenderTarget(this.w, this.h, {
        type: THREE.HalfFloatType, samples: q.msaa, depthTexture: new THREE.DepthTexture(this.w, this.h, THREE.UnsignedIntType),
      });
      this.buildPasses();
    }
    this.sceneRT.setSize(this.w, this.h);
    this.compRT.setSize(this.w, this.h);
    this.aoRT.setSize(half[0], half[1]);
    this.raysRT.setSize(Math.max(2, this.w >> 2), Math.max(2, this.h >> 2));
    this.glowRT.setSize(half[0], half[1]);
    this.glowRes.set(half[0], half[1]);
    this.mips.forEach((m, i) => m.setSize(Math.max(2, this.w >> (i + 2)), Math.max(2, this.h >> (i + 2))));
    this.reflRT.setSize(Math.max(4, Math.floor(this.w * (q.refl || 0.1))), Math.max(4, Math.floor(this.h * (q.refl || 0.1))));
    this.hasPrev = false;
  }

  resetHistory() {
    this.hasPrev = false;
  }

  private draw(mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null) {
    this.quad.material = mat;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.qScene, this.qCam);
  }

  private renderReflection(camera: THREE.PerspectiveCamera, point: THREE.Vector3, normal: THREE.Vector3, hide: THREE.Object3D[]) {
    const m = this.mirror;
    const camPos = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    const view = point.clone().sub(camPos);
    if (view.dot(normal) > 0) return false;
    view.reflect(normal).negate().add(point);
    const rot = new THREE.Matrix4().extractRotation(camera.matrixWorld);
    const look = new THREE.Vector3(0, 0, -1).applyMatrix4(rot).add(camPos);
    const target = point.clone().sub(look).reflect(normal).negate().add(point);
    m.position.copy(view);
    m.up.set(0, 1, 0).applyMatrix4(rot).reflect(normal);
    m.lookAt(target);
    m.far = camera.far;
    m.updateMatrixWorld();
    m.projectionMatrix.copy(camera.projectionMatrix);
    shared.uReflMat.value
      .set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
      .multiply(m.projectionMatrix).multiply(m.matrixWorldInverse);
    // oblique near plane so nothing below the road leaks into the mirror
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, point).applyMatrix4(m.matrixWorldInverse);
    const clip = new THREE.Vector4(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
    const e = m.projectionMatrix.elements;
    const q = new THREE.Vector4((Math.sign(clip.x) + e[8]) / e[0], (Math.sign(clip.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
    clip.multiplyScalar(2 / clip.dot(q));
    e[2] = clip.x; e[6] = clip.y; e[10] = clip.z + 1 - 0.003; e[14] = clip.w;

    const vis = hide.map((o) => o.visible);
    hide.forEach((o) => (o.visible = false));
    shared.uReflOn.value = 0;
    shared.tRefl.value = null;
    this.renderer.setRenderTarget(this.reflRT);
    this.renderer.clear();
    this.renderer.render(this.scene, m);
    hide.forEach((o, i) => (o.visible = vis[i]));
    return true;
  }

  render(o: {
    camera: THREE.PerspectiveCamera;
    car: THREE.Object3D;
    reflPoint: THREE.Vector3;
    reflNormal: THREE.Vector3;
    hideInReflection: THREE.Object3D[];
    speedBlur: number;
    fogBase: number;
  }) {
    const q = QUALITY[this.quality];
    const r = this.renderer;
    const cam = o.camera;
    cam.updateMatrixWorld();
    r.shadowMap.needsUpdate = true;

    let reflOn = false;
    if (q.refl) reflOn = this.renderReflection(cam, o.reflPoint, o.reflNormal, o.hideInReflection);
    shared.uReflOn.value = reflOn ? 1 : 0;
    shared.tRefl.value = reflOn ? this.reflRT.texture : null;

    r.setRenderTarget(this.sceneRT);
    r.clear();
    r.render(this.scene, cam);
    const depth = this.sceneRT.depthTexture!;
    const invViewProj = new THREE.Matrix4().multiplyMatrices(cam.matrixWorld, cam.projectionMatrixInverse);

    // selective bloom: only emissive meshes, depth tested against the scene
    r.setRenderTarget(this.glowRT);
    r.clear();
    const saved = this.glowMeshes.map((m) => m.material);
    let any = false;
    for (const m of this.glowMeshes) {
      const g = m.userData.glow as { color: THREE.Color; intensity: number };
      const mat = m.userData.glowMat as THREE.ShaderMaterial;
      mat.uniforms.uColor.value.copy(g.color).multiplyScalar(g.intensity);
      mat.uniforms.tDepth.value = depth;
      m.material = mat;
      if (g.intensity > 0) any = true;
    }
    if (any) {
      const mask = cam.layers.mask;
      cam.layers.set(1);
      r.render(this.scene, cam);
      cam.layers.mask = mask;
    }
    this.glowMeshes.forEach((m, i) => (m.material = saved[i]));

    r.autoClear = false;
    let src = this.glowRT;
    for (const mip of this.mips) {
      this.down.uniforms.tSrc.value = src.texture;
      this.down.uniforms.uTexel.value.set(1 / src.width, 1 / src.height);
      this.draw(this.down, mip);
      src = mip;
    }
    for (let i = this.mips.length - 1; i > 0; i--) {
      this.up.uniforms.tSrc.value = this.mips[i].texture;
      this.up.uniforms.uTexel.value.set(1 / this.mips[i].width, 1 / this.mips[i].height);
      this.draw(this.up, this.mips[i - 1]);
    }

    if (q.ao) {
      const u = this.ao.uniforms;
      u.tDepth.value = depth;
      u.uProj.value.copy(cam.projectionMatrix);
      u.uInvProj.value.copy(cam.projectionMatrixInverse);
      u.uTexel.value.set(1 / this.w, 1 / this.h);
      this.draw(this.ao, this.aoRT);
    }

    // light shafts toward the sun
    let rayAmt = 0;
    if (q.rays) {
      const fwd = new THREE.Vector3();
      cam.getWorldDirection(fwd);
      const facing = fwd.dot(SUN_DIR);
      if (facing > 0.1) {
        const p = SUN_DIR.clone().multiplyScalar(1000).add(cam.position).project(cam);
        const u = this.rays.uniforms;
        u.tDepth.value = depth;
        u.tColor.value = this.sceneRT.texture;
        u.uSunUv.value.set(p.x * 0.5 + 0.5, p.y * 0.5 + 0.5);
        u.uAspect.value = cam.aspect;
        rayAmt = Math.min(1, (facing - 0.1) * 2.5) * 0.36;
        this.draw(this.rays, this.raysRT);
      }
    }

    const c = this.comp.uniforms;
    c.tColor.value = this.sceneRT.texture;
    c.tDepth.value = depth;
    c.tAO.value = this.aoRT.texture;
    c.tRays.value = this.raysRT.texture;
    c.uUseAO.value = q.ao ? 1 : 0;
    c.uAoTexel.value.set(1 / this.aoRT.width, 1 / this.aoRT.height);
    c.uRays.value = rayAmt;
    c.uInvViewProj.value.copy(invViewProj);
    c.uCarInv.value.copy(o.car.matrixWorld).invert();
    c.uCam.value.copy(cam.position);
    c.uBase.value = o.fogBase;
    this.draw(this.comp, this.compRT);

    const viewProj = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    const f = this.final.uniforms;
    f.tColor.value = this.compRT.texture;
    f.tDepth.value = depth;
    f.tBloom.value = this.mips[0].texture;
    f.uInvViewProj.value.copy(invViewProj);
    f.uPrevViewProj.value.copy(this.hasPrev ? this.prevViewProj : viewProj);
    f.uBlur.value = this.hasPrev ? o.speedBlur : 0;
    this.draw(this.final, null);
    r.autoClear = true;

    this.prevViewProj.copy(viewProj);
    this.hasPrev = true;
  }

  dispose() {
    [this.sceneRT, this.aoRT, this.raysRT, this.compRT, this.glowRT, this.reflRT, ...this.mips].forEach((t) => t?.dispose());
  }
}
