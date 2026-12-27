import * as THREE from 'three';
import { getTextures } from './noise';
import { HALF_W } from './track';

/** Uniforms shared by every material / pass. */
export const shared = {
  uTime: { value: 0 },
  tRefl: { value: null as THREE.Texture | null },
  uReflMat: { value: new THREE.Matrix4() },
  uReflOn: { value: 0 },
};

export const sunElevation = (14 * Math.PI) / 180;
const az = (70 * Math.PI) / 180;
export const SUN_DIR = new THREE.Vector3(
  Math.cos(sunElevation) * Math.sin(az), Math.sin(sunElevation), -Math.cos(sunElevation) * Math.cos(az));

const COMMON = /* glsl */ `
varying vec3 vW;
varying vec3 vWN;
uniform sampler2D tNoise, tRockN, tAsphN, tSnowN;
vec3 triN(sampler2D t, vec3 p, vec3 n, float k) {
  vec3 w = pow(abs(n), vec3(4.0)); w /= (w.x + w.y + w.z);
  vec3 x = texture2D(t, p.zy).xyz * 2.0 - 1.0;
  vec3 y = texture2D(t, p.xz).xyz * 2.0 - 1.0;
  vec3 z = texture2D(t, p.xy).xyz * 2.0 - 1.0;
  x.xy *= k; y.xy *= k; z.xy *= k;
  x = vec3(x.xy + n.zy, abs(x.z) * n.x);
  y = vec3(y.xy + n.xz, abs(y.z) * n.y);
  z = vec3(z.xy + n.xy, abs(z.z) * n.z);
  return normalize(x.zyx * w.x + y.xzy * w.y + z.xyz * w.z);
}
vec4 triC(sampler2D t, vec3 p, vec3 n) {
  vec3 w = pow(abs(n), vec3(4.0)); w /= (w.x + w.y + w.z);
  return texture2D(t, p.zy) * w.x + texture2D(t, p.xz) * w.y + texture2D(t, p.xy) * w.z;
}
mat2 rot2 = mat2(0.80, -0.60, 0.60, 0.80);
`;

interface Inject {
  body: string; // sets diffuseColor, surfR, surfN
  vertexPars?: string;
  vertex?: string;
  fragPars?: string;
  afterLight?: string;
  output?: string;
  uniforms?: Record<string, THREE.IUniform>;
}

function patch<T extends THREE.MeshStandardMaterial>(mat: T, key: string, inj: Inject): T {
  const tex = getTextures();
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, {
      tNoise: { value: tex.noise }, tRockN: { value: tex.rockN }, tAsphN: { value: tex.asphaltN },
      tSnowN: { value: tex.snowN }, ...inj.uniforms,
    });
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vW;\nvarying vec3 vWN;\n${inj.vertexPars ?? ''}`)
      .replace('#include <project_vertex>', `${inj.vertex ?? ''}
      #include <project_vertex>
      {
        vec4 wp = vec4(transformed, 1.0);
        vec3 on = objectNormal;
        #ifdef USE_INSTANCING
          wp = instanceMatrix * wp;
          on = mat3(instanceMatrix) * on;
        #endif
        vW = (modelMatrix * wp).xyz;
        vWN = normalize(mat3(modelMatrix) * on);
      }`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${COMMON}\n${inj.fragPars ?? ''}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 surfN = normalize(vWN) * (gl_FrontFacing ? 1.0 : -1.0);
        float surfR = roughness;
        ${inj.body}`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = surfR;')
      .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(surfN, 0.0)).xyz);')
      .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>\n${inj.afterLight ?? ''}`)
      .replace('#include <opaque_fragment>', `${inj.output ?? ''}\n#include <opaque_fragment>`);
  };
  mat.customProgramCacheKey = () => key;
  return mat;
}

const BAKE_V = { vertexPars: 'attribute vec2 aBake;\nvarying vec2 vBake;', vertex: 'vBake = aBake;' };
const BAKE_L = `
  reflectedLight.directDiffuse *= vBake.x;
  reflectedLight.directSpecular *= vBake.x;
  reflectedLight.indirectDiffuse *= vBake.y;
  reflectedLight.indirectSpecular *= vBake.y;`;

export function terrainMaterial() {
  return patch(new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0, envMapIntensity: 0.55 }), 'terrain', {
    ...BAKE_V,
    fragPars: 'varying vec2 vBake;',
    afterLight: BAKE_L,
    body: /* glsl */ `
      vec3 gn = surfN;
      float big = texture2D(tNoise, vW.xz / 310.0).r;
      float mid = texture2D(tNoise, rot2 * vW.xz / 57.0).g;
      float med2 = triC(tNoise, vW / 23.0, gn).r;
      float fine = triC(tNoise, vW / 4.3, gn).b;
      float fine2 = triC(tNoise, vW / 1.3, gn).b;
      float crack = triC(tNoise, vW / 17.0, gn).a;

      // rock with tilted strata
      float strata = texture2D(tNoise, vec2((vW.y + vW.x * 0.16 + med2 * 9.0) / 46.0, vW.z / 700.0)).g;
      vec3 rock = mix(vec3(0.085, 0.066, 0.055), vec3(0.245, 0.195, 0.150), strata);
      rock = mix(rock, vec3(0.135, 0.130, 0.135), smoothstep(0.4, 0.75, big));
      rock = mix(rock, vec3(0.33, 0.23, 0.14), smoothstep(0.62, 0.9, mid) * 0.5);
      rock *= (0.7 + med2 * 0.62) * (0.72 + fine * 0.56) * (1.0 - crack * 0.55);

      vec3 grass = mix(vec3(0.105, 0.105, 0.032), vec3(0.30, 0.215, 0.070), smoothstep(0.25, 0.75, mid));
      grass = mix(grass, vec3(0.16, 0.075, 0.035), smoothstep(0.6, 0.85, med2) * 0.7);
      grass *= (0.65 + fine2 * 0.7) * (0.8 + fine * 0.4);
      vec3 soil = mix(vec3(0.13, 0.085, 0.052), vec3(0.25, 0.185, 0.125), mid) * (0.7 + fine2 * 0.6);

      float slopeF = smoothstep(0.70, 0.88, gn.y + (med2 - 0.5) * 0.25);
      float veg = smoothstep(0.30, 0.60, big + (mid - 0.5) * 0.7 + (fine - 0.5) * 0.25);
      veg *= 1.0 - smoothstep(130.0, 250.0, vW.y + (med2 - 0.5) * 90.0);
      vec3 ground = mix(soil, grass, veg);
      vec3 col = mix(rock, ground, slopeF);

      float snowLine = smoothstep(125.0, 290.0, vW.y + (big - 0.5) * 170.0);
      float snowPatch = smoothstep(0.78 - snowLine * 0.62, 0.86 - snowLine * 0.62, mid * 0.55 + med2 * 0.3 + fine * 0.15 + (gn.y - 0.8) * 0.7);
      float snow = snowPatch * smoothstep(0.52, 0.72, gn.y + (fine - 0.5) * 0.2) * smoothstep(40.0, 130.0, vW.y + big * 60.0);
      vec3 snowC = vec3(0.78, 0.81, 0.86) * (0.9 + mid * 0.14) * (0.95 + fine2 * 0.08);
      col = mix(col, snowC, snow);

      float wetRock = smoothstep(0.66, 0.78, texture2D(tNoise, vW.xz / 83.0).r) * (1.0 - snow);
      col *= 1.0 - wetRock * 0.42;
      diffuseColor.rgb = col;
      surfR = mix(0.86 + fine * 0.12, 0.28, wetRock);
      surfR = mix(surfR, 0.95, slopeF * veg);
      surfR = mix(surfR, 0.5 + fine2 * 0.2, snow);

      vec3 rn = triN(tRockN, vW / 13.0, gn, 1.25);
      rn = normalize(rn + (triN(tRockN, vW / 2.9, gn, 0.8) - gn));
      vec3 gr = triN(tAsphN, vW / 2.3, gn, 0.9);
      vec3 sn = triN(tSnowN, vW / 7.0, gn, 0.55);
      surfN = normalize(mix(rn, gr, slopeF * 0.85));
      surfN = normalize(mix(surfN, sn, snow));
    `,
  });
}

export function roadMaterial() {
  return patch(new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0, envMapIntensity: 0.7 }), 'road', {
    uniforms: { tRefl: shared.tRefl, uReflMat: shared.uReflMat, uReflOn: shared.uReflOn },
    vertexPars: 'attribute vec4 aRoad;\nattribute vec2 aBake;\nvarying vec4 vRoad;\nvarying vec2 vBake;',
    vertex: 'vRoad = aRoad; vBake = aBake;',
    fragPars: 'varying vec4 vRoad;\nvarying vec2 vBake;\nuniform sampler2D tRefl;\nuniform mat4 uReflMat;\nuniform float uReflOn;\nfloat gWet, gPud;',
    afterLight: BAKE_L,
    body: /* glsl */ `
      float s = vRoad.x, lat = vRoad.y;
      float alat = abs(lat);
      float big = texture2D(tNoise, vW.xz / 67.0).r;
      float mid = texture2D(tNoise, rot2 * vW.xz / 13.0).g;
      float fine = texture2D(tNoise, vW.xz / 2.7).b;
      float grain = texture2D(tNoise, rot2 * vW.xz / 0.9).b;
      float crack = texture2D(tNoise, rot2 * vW.xz / 19.0).a;

      vec3 col = mix(vec3(0.030, 0.030, 0.033), vec3(0.082, 0.076, 0.072), big);
      col *= (0.72 + mid * 0.56) * (0.6 + grain * 0.8) * (0.85 + fine * 0.3);
      col += step(0.80, grain) * vec3(0.07, 0.065, 0.058);
      // repair patches and polished tyre ruts
      col *= 1.0 - 0.38 * smoothstep(0.73, 0.75, texture2D(tNoise, vec2(s / 190.0, lat / 37.0)).g);
      float rut = exp(-pow((alat - 2.0) * 1.5, 2.0)) + exp(-pow((alat - 4.0) * 1.8, 2.0)) * 0.5;
      col *= 1.0 - rut * 0.22 * (0.5 + big);
      col *= 1.0 - crack * 0.7;

      float worn = smoothstep(0.18, 0.55, mid * 0.6 + fine * 0.4);
      float dash = step(fract(s / 9.0), 0.55);
      float centre = (1.0 - smoothstep(0.08, 0.11, alat)) * dash * worn;
      float edge = (1.0 - smoothstep(0.07, 0.10, abs(alat - ${(HALF_W - 0.4).toFixed(2)}))) * worn;
      col = mix(col, vec3(0.62, 0.38, 0.04) * (0.7 + grain * 0.6), centre);
      col = mix(col, vec3(0.55, 0.55, 0.52) * (0.7 + grain * 0.6), edge);

      float shoulder = smoothstep(${(HALF_W - 0.1).toFixed(2)}, ${(HALF_W + 0.3).toFixed(2)}, alat + (mid - 0.5) * 0.9);
      float pebble = texture2D(tAsphN, vW.xz / 3.1).a;
      vec3 gravel = mix(vec3(0.085, 0.058, 0.038), vec3(0.25, 0.20, 0.15), mid) * (0.45 + pebble * 1.1);
      float mud = smoothstep(0.52, 0.7, big);
      gravel = mix(gravel, vec3(0.055, 0.035, 0.022), mud);
      col = mix(col, gravel, shoulder);

      float snowDust = smoothstep(150.0, 270.0, vW.y) * smoothstep(${(HALF_W - 1.0).toFixed(2)}, ${(HALF_W + 1.4).toFixed(2)}, alat + (mid - 0.5) * 3.0 + (fine - 0.5));

      gWet = clamp(vRoad.z + (fine - 0.5) * 0.5 * step(0.01, vRoad.z), 0.0, 1.0) * (1.0 - snowDust);
      gPud = smoothstep(0.35, 0.65, vRoad.w + (mid - 0.5) * 0.35 + (fine - 0.5) * 0.25) * step(0.02, vRoad.w) * (1.0 - snowDust);
      col *= 1.0 - gWet * 0.48;
      col = mix(col, col * 0.45 + vec3(0.006, 0.008, 0.01), gPud);
      col = mix(col, vec3(0.74, 0.78, 0.84) * (0.85 + fine * 0.25), snowDust);
      diffuseColor.rgb = col;

      surfR = 0.85 + (grain - 0.5) * 0.14 - rut * 0.1;
      surfR = mix(surfR, 0.62, max(centre, edge));
      surfR = mix(surfR, mix(0.95, 0.42, mud), shoulder);
      surfR = mix(surfR, 0.2 + (fine - 0.5) * 0.12, gWet);
      surfR = mix(surfR, 0.02, gPud);
      surfR = mix(surfR, 0.6, snowDust);

      vec3 n0 = surfN;
      vec3 a = triN(tAsphN, vW / 2.4, n0, 0.85);
      vec3 b = triN(tRockN, vec3(rot2 * vW.xz, vW.y).xzy / 11.0, n0, 0.22 + shoulder * 0.8);
      surfN = normalize(a + (b - n0));
      surfN = normalize(mix(surfN, n0, max(gPud, gWet * 0.55)));
    `,
    output: /* glsl */ `
      {
        vec3 V = normalize(cameraPosition - vW);
        float ndv = clamp(dot(surfN, V), 0.0, 1.0);
        float fres = 0.025 + 0.975 * pow(1.0 - ndv, 5.0);
        float gloss = pow(1.0 - clamp(surfR, 0.0, 1.0), 2.0);
        if (uReflOn > 0.5) {
          vec4 rc = uReflMat * vec4(vW, 1.0);
          if (rc.w > 0.0) {
            vec2 uv = rc.xy / rc.w + (surfN.xz - vWN.xz) * (0.02 + surfR * 0.05);
            if (uv.x > 0.0 && uv.x < 1.0 && uv.y > 0.0 && uv.y < 1.0) {
              float lod = surfR * 8.0;
              vec3 refl = textureLod(tRefl, uv, lod).rgb;
              vec2 o = vec2(0.0025, 0.009) * surfR;
              refl = (refl * 2.0 + textureLod(tRefl, uv + o, lod).rgb + textureLod(tRefl, uv - o, lod).rgb) * 0.25;
              float k = clamp(fres * 1.6 + gPud * 0.22 + gWet * 0.05, 0.0, 0.92) * gloss;
              outgoingLight = mix(outgoingLight, refl, k);
            }
          }
        }
      }`,
  });
}

/** Triplanar rock / stone with optional snow caps. */
export function rockMaterial(color = 0x6b5d50, snow = true) {
  return patch(new THREE.MeshStandardMaterial({ color, roughness: 0.9, envMapIntensity: 0.55 }), 'rock' + (snow ? 's' : ''), {
    body: /* glsl */ `
      vec3 gn = surfN;
      float big = triC(tNoise, vW / 29.0, gn).r;
      float mid = triC(tNoise, vW / 5.3, gn).g;
      float fine = triC(tNoise, vW / 1.1, gn).b;
      float crack = triC(tNoise, vW / 4.0, gn).a;
      diffuseColor.rgb *= (0.55 + big * 0.9) * (0.7 + mid * 0.6) * (0.75 + fine * 0.5) * (1.0 - crack * 0.5);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.19, 0.17, 0.05), smoothstep(0.68, 0.82, mid) * 0.35);
      float wet = smoothstep(0.66, 0.8, texture2D(tNoise, vW.xz / 41.0).r);
      diffuseColor.rgb *= 1.0 - wet * 0.45;
      surfR = mix(0.9, 0.25, wet);
      surfN = triN(tRockN, vW / 3.3, gn, 1.2);
      ${snow ? `float sn = smoothstep(0.55, 0.8, gn.y + (mid - 0.5) * 0.6) * smoothstep(110.0, 230.0, vW.y + big * 70.0);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.78, 0.81, 0.86), sn);
      surfR = mix(surfR, 0.55, sn);
      surfN = normalize(mix(surfN, gn, sn * 0.7));` : ''}
    `,
  });
}

export function snowMaterial() {
  return patch(new THREE.MeshStandardMaterial({ roughness: 0.55, envMapIntensity: 0.6 }), 'snow', {
    body: /* glsl */ `
      float mid = triC(tNoise, vW / 7.0, surfN).g;
      float fine = triC(tNoise, vW / 0.8, surfN).b;
      float dirt = smoothstep(0.55, 0.8, triC(tNoise, vW / 3.0, surfN).r) * (1.0 - smoothstep(0.1, 0.8, surfN.y));
      diffuseColor.rgb = vec3(0.78, 0.81, 0.87) * (0.86 + mid * 0.2) * (0.93 + fine * 0.12);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.30, 0.25, 0.20), dirt * 0.55);
      surfR = 0.45 + fine * 0.3;
      surfN = triN(tSnowN, vW / 2.6, surfN, 0.9);
    `,
  });
}

/** Weathered paint / metal / wood with grain, rust and scratches. */
export function weatheredMaterial(color: number, rough: number, metal: number, grime = 0.5) {
  return patch(new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, side: THREE.DoubleSide }), 'weathered', {
    uniforms: { uGrime: { value: grime } },
    fragPars: 'uniform float uGrime;',
    body: /* glsl */ `
      float big = triC(tNoise, vW / 9.0, surfN).r;
      float fine = triC(tNoise, vW / 0.7, surfN).b;
      float rust = smoothstep(0.58, 0.78, triC(tNoise, vW / 3.3, surfN).g) * uGrime;
      diffuseColor.rgb *= (0.75 + big * 0.5) * (0.8 + fine * 0.4);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.14, 0.065, 0.03), rust);
      surfR = clamp(surfR + (fine - 0.5) * 0.25 + rust * 0.4, 0.05, 1.0);
      surfN = triN(tRockN, vW / 1.9, surfN, 0.22);
    `,
  });
}

/** Giant distant peaks: banded rock, hanging glaciers and baked shadows. */
export function mountainMaterial(snowLine: number) {
  return patch(new THREE.MeshStandardMaterial({ roughness: 0.82, envMapIntensity: 0.45 }), 'mountain' + snowLine, {
    ...BAKE_V,
    uniforms: { uSnow: { value: snowLine } },
    fragPars: 'varying vec2 vBake;\nuniform float uSnow;',
    afterLight: BAKE_L,
    body: /* glsl */ `
      vec3 gn = surfN;
      float big = triC(tNoise, vW / 1700.0, gn).r;
      float mid = triC(tNoise, vW / 390.0, gn).g;
      float fine = triC(tNoise, vW / 74.0, gn).b;
      float streak = texture2D(tNoise, vec2((vW.x + vW.z) / 260.0, vW.y / 1500.0)).g;
      vec3 rock = mix(vec3(0.045, 0.042, 0.048), vec3(0.17, 0.135, 0.11), mid);
      rock *= 0.6 + fine * 0.8;
      // the summit "yellow band"
      float band = smoothstep(55.0, 0.0, abs(vW.y - (uSnow + 830.0) + (mid - 0.5) * 60.0));
      rock = mix(rock, vec3(0.36, 0.23, 0.10), band * 0.7 * step(300.0, uSnow));
      float h = smoothstep(uSnow - 260.0, uSnow + 320.0, vW.y + (big - 0.5) * 420.0);
      float snow = smoothstep(0.76 - h * 0.36, 0.84 - h * 0.34, gn.y + (streak - 0.5) * 0.75 + (fine - 0.5) * 0.25 + (mid - 0.5) * 0.2) * smoothstep(0.02, 0.3, h);
      vec3 low = mix(vec3(0.055, 0.052, 0.032), vec3(0.14, 0.10, 0.065), mid) * (0.7 + fine * 0.6);
      vec3 col = mix(low, rock, smoothstep(uSnow - 520.0, uSnow - 160.0, vW.y + (mid - 0.5) * 200.0));
      col = mix(col, vec3(0.80, 0.83, 0.90) * (0.9 + fine * 0.2), snow);
      diffuseColor.rgb = col;
      surfR = mix(0.9, 0.58, snow);
      surfN = triN(tRockN, vW / 330.0, gn, mix(1.3, 0.55, snow));
      surfN = normalize(surfN + (triN(tRockN, vW / 83.0, gn, mix(0.8, 0.25, snow)) - gn));
    `,
  });
}

/** Mark a mesh as emissive so that only it feeds the bloom pass. */
export function glow(mesh: THREE.Mesh, color: THREE.ColorRepresentation, intensity: number) {
  mesh.userData.glow = { color: new THREE.Color(color), intensity };
  mesh.layers.enable(1);
  return mesh;
}

export function emissiveMat(color: THREE.ColorRepresentation, intensity: number) {
  return new THREE.MeshStandardMaterial({ color: 0x111111, emissive: color, emissiveIntensity: intensity, roughness: 0.2 });
}

export function canvasTexture(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void) {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  draw(cv.getContext('2d')!);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}
