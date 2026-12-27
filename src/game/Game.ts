import * as THREE from 'three';
import { Audio } from './audio';
import { Car } from './car';
import { Puffs, SkidMarks, createSnow } from './effects';
import { SUN_DIR, shared } from './materials';
import { clamp, lerp, smooth } from './noise';
import { Physics, type Input } from './physics';
import { Pipeline, QUALITY, type Quality } from './pipeline';
import { HALF_W } from './track';
import { EVEREST, World } from './world';

export type Phase = 'loading' | 'ready' | 'playing' | 'paused' | 'finished';
export type CamMode = 'Chase' | 'Hood' | 'Cinematic';

export interface Hud {
  speed: number; gear: string; rpm: number; altitude: number; progress: number; remaining: number;
  checkpoint: number; total: number; time: number; camera: CamMode; lights: boolean; surface: string;
  everest: { x: number; y: number } | null; drifting: boolean; car: [number, number, number]; fps: number;
}

export interface GameEvents {
  loading: (p: number, msg: string) => void;
  phase: (p: Phase) => void;
  hud: (h: Hud) => void;
  toast: (msg: string) => void;
}

const UP = new THREE.Vector3(0, 1, 0);
export const altitudeAt = (y: number) => Math.round(4380 + y * 3.2);

export class Game {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(62, 1, 0.3, 16000);
  private world = new World();
  private car = new Car();
  private physics!: Physics;
  private pipeline: Pipeline;
  private audio = new Audio();
  private puffs = new Puffs();
  private skids = new SkidMarks();
  private snow = createSnow(2600);
  private sun = new THREE.DirectionalLight(0xffbd7c, 6.4);
  private keys = new Set<string>();
  private phase: Phase = 'loading';
  private quality: Quality;
  private camMode: CamMode = 'Chase';
  private raf = 0;
  private last = 0;
  private acc = 0;
  private time = 0;
  private raceTime = 0;
  private hudTimer = 0;
  private camPos = new THREE.Vector3();
  private camLook = new THREE.Vector3();
  private camDir = new THREE.Vector3(0, 0, -1);
  private trauma = 0;
  private bob = 0; private bobV = 0;
  private pitch = 0; private pitchV = 0;
  private roll = 0; private rollV = 0;
  private bodyPitch = 0; private bodyRoll = 0;
  private lastForward = 0;
  private flame = 0;
  private lastThrottle = 0;
  private finishT = 0;
  private fogBase = 0;
  private everestSeen: { x: number; y: number } | null = null;
  private fps = 60;
  private slowTime = 0;
  private disposed = false;

  constructor(private canvas: HTMLCanvasElement, private events: GameEvents, quality: Quality) {
    this.quality = quality;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.pipeline = new Pipeline(this.renderer, this.scene);
  }

  get minimapPath(): [number, number][] {
    return this.world.track.samples.filter((_, i) => i % 6 === 0).map((s) => [s.x, s.z]);
  }
  get checkpointPositions(): [number, number][] {
    return this.world.track.checkpoints.map((c) => {
      const s = this.world.track.sampleAt(c);
      return [s.x, s.z];
    });
  }

  async init() {
    const tick = (p: number, msg: string) => {
      // a disposed instance (React strict mode) simply stops building
      if (this.disposed) return new Promise<void>(() => {});
      this.events.loading(p, msg);
      return new Promise<void>((r) => setTimeout(r, 0));
    };
    await tick(0.02, 'Mixing rock and snow');
    await this.world.build(tick);
    if (this.disposed) return;
    await tick(0.94, 'Tuning the rally car');
    this.physics = new Physics(this.world);
    this.scene.add(this.world.group, this.car.root, this.puffs.points, this.skids.mesh, this.snow);
    this.setupLights();
    this.pipeline.collectGlow();
    this.resize();
    window.addEventListener('resize', this.resize);
    window.addEventListener('keydown', this.keyDown);
    window.addEventListener('keyup', this.keyUp);
    window.addEventListener('blur', this.blur);
    this.syncCar(0.016, { throttle: 0, brake: 0, steer: 0, handbrake: false });
    await tick(0.97, 'Compiling shaders');
    this.setPhase('ready');
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  private setupLights() {
    this.scene.add(new THREE.HemisphereLight(0x8db4f5, 0x72594a, 1.25));
    const s = this.sun;
    s.castShadow = true;
    s.shadow.bias = -0.00015;
    s.shadow.normalBias = 0.06;
    s.shadow.radius = 2.5;
    const c = s.shadow.camera;
    c.left = c.bottom = -70;
    c.right = c.top = 70;
    c.near = 1;
    c.far = 620;
    this.scene.add(s, s.target);
    // environment map: sky, dark ground and a ring of mountains for paint reflections
    const env = new THREE.Scene();
    const sky = this.world.sky.clone();
    env.add(sky);
    const ring = new THREE.CylinderGeometry(60, 60, 16, 96, 1, true);
    const p = ring.attributes.position;
    for (let i = 0; i < p.count; i++) if (p.getY(i) > 0) p.setY(i, 3 + Math.abs(Math.sin(i * 1.7) * 7 + Math.sin(i * 0.43) * 5));
    env.add(new THREE.Mesh(ring, new THREE.MeshBasicMaterial({ color: 0x3b3d4a, side: THREE.BackSide })));
    const ground = new THREE.Mesh(new THREE.CircleGeometry(60, 48).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x2a231d }));
    ground.position.y = -3;
    env.add(ground);
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(env, 0.02, 0.1, 500).texture;
    this.scene.environmentIntensity = 0.75;
    pmrem.dispose();
  }

  private resize = () => {
    const w = this.canvas.parentElement!.clientWidth, h = this.canvas.parentElement!.clientHeight;
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
    const q = QUALITY[this.quality];
    if (this.sun.shadow.mapSize.x !== q.shadow) {
      this.sun.shadow.mapSize.set(q.shadow, q.shadow);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
    this.pipeline.setSize(w, h, this.quality);
    const scale = (h * this.renderer.getPixelRatio()) / (2 * Math.tan((this.camera.fov * Math.PI) / 360));
    (this.puffs.points.material as THREE.ShaderMaterial).uniforms.uScale.value = scale;
    (this.snow.material as THREE.ShaderMaterial).uniforms.uScale.value = scale;
    this.snow.geometry.setDrawRange(0, this.quality === 'low' ? 700 : this.quality === 'medium' ? 1600 : 2600);
  };

  private setPhase(p: Phase) {
    this.phase = p;
    this.events.phase(p);
  }

  private blur = () => {
    this.keys.clear();
    if (this.phase === 'playing') this.pause();
  };

  private keyDown = (e: KeyboardEvent) => {
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
    this.keys.add(e.code);
    if (e.repeat) return;
    if (e.code === 'Escape' || e.code === 'KeyP') {
      if (this.phase === 'playing') this.pause();
      else if (this.phase === 'paused') this.resume();
    }
    if (e.code === 'Enter' && this.phase === 'ready') this.start();
    if (e.code === 'KeyC') this.cycleCamera();
    if (e.code === 'KeyL') this.toggleLights();
    if (e.code === 'KeyR' && this.phase === 'playing') this.resetCar();
  };
  private keyUp = (e: KeyboardEvent) => this.keys.delete(e.code);

  setKey(code: string, down: boolean) {
    if (down) this.keys.add(code);
    else this.keys.delete(code);
  }

  start() {
    this.audio.start();
    this.setPhase('playing');
  }
  pause() {
    this.keys.clear();
    this.audio.suspend();
    this.setPhase('paused');
  }
  resume() {
    this.keys.clear();
    this.audio.resume();
    this.setPhase('playing');
  }
  restart() {
    this.physics.restart();
    this.world.gates.forEach((g) => this.paintGate(g, false));
    this.raceTime = this.finishT = 0;
    this.skids.clear();
    this.puffs.clear();
    this.keys.clear();
    this.snapCamera();
    this.audio.start();
    this.setPhase('playing');
  }
  resetCar() {
    this.physics.place(this.physics.falling > 0 ? this.physics.checkpointS() : Math.max(this.physics.safeS, 8));
    this.skids.clear();
    this.snapCamera();
    this.events.toast('Car reset to the road');
  }
  cycleCamera() {
    const modes: CamMode[] = ['Chase', 'Hood', 'Cinematic'];
    this.camMode = modes[(modes.indexOf(this.camMode) + 1) % 3];
    this.snapCamera();
    this.events.toast(`${this.camMode} camera`);
  }
  toggleLights() {
    this.car.headlights = !this.car.headlights;
    this.events.toast(`Headlights ${this.car.headlights ? 'on' : 'off'}`);
  }
  setQuality(q: Quality) {
    this.quality = q;
    if (this.phase !== 'loading') this.resize();
  }

  private snapCamera() {
    this.camPos.set(0, 0, 0);
    this.pipeline.resetHistory();
  }

  private paintGate(g: World['gates'][number], passed: boolean) {
    g.passed = passed;
    const color = passed ? 0x35ff8a : 0xffa21f;
    for (const m of g.lamps) {
      (m.material as THREE.MeshStandardMaterial).emissive.set(color);
      m.userData.glow.color.set(color);
    }
  }

  private input(): Input {
    const k = (...c: string[]) => c.some((x) => this.keys.has(x));
    if (this.phase === 'finished') return { throttle: 0, brake: this.physics.forward > 0.6 ? 0.7 : 0, steer: 0, handbrake: this.physics.speed < 4 };
    if (this.phase !== 'playing') return { throttle: 0, brake: 0, steer: 0, handbrake: false };
    return {
      throttle: k('KeyW', 'ArrowUp') ? 1 : 0,
      brake: k('KeyS', 'ArrowDown') ? 1 : 0,
      steer: (k('KeyA', 'ArrowLeft') ? 1 : 0) - (k('KeyD', 'ArrowRight') ? 1 : 0),
      handbrake: k('Space'),
    };
  }

  private frame = (now: number) => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.frame);
    const raw = (now - this.last) / 1000;
    this.last = now;
    const dt = Math.min(0.1, Math.max(0.001, raw));
    this.fps = lerp(this.fps, 1 / dt, 0.05);
    const running = this.phase !== 'paused';
    if (running) {
      this.time += dt;
      shared.uTime.value = this.time;
    }
    const input = this.input();
    const P = this.physics;

    if (this.phase === 'playing' || this.phase === 'finished') {
      this.acc += dt;
      while (this.acc > 1 / 120) {
        P.step(1 / 120, input);
        this.acc -= 1 / 120;
      }
      if (this.phase === 'playing') this.raceTime += dt;
      this.handleEvents();
      // hint if the frame rate stays low
      if (this.phase === 'playing' && this.fps < 28 && this.quality !== 'low') {
        this.slowTime += dt;
        if (this.slowTime > 6) {
          this.slowTime = -1e9;
          this.events.toast('Low frame rate: try a lower quality in the pause menu');
        }
      }
    }
    if (this.phase === 'finished') this.finishT += dt;

    if (running) {
      this.syncCar(dt, input);
      this.effects(dt, input);
      this.audio.update(dt, {
        rpm: P.rpm, throttle: input.throttle, speed: P.speed, braking: P.braking, surface: P.surface,
        skid: P.airborne ? 0 : clamp((Math.abs(P.side) - 1.8) / 7 + (input.handbrake && P.speed > 6 ? 0.4 : 0), 0, 1),
        altitude: smooth(100, 300, P.y),
      });
    }
    this.updateCamera(running ? dt : 0);
    this.render(dt);

    this.hudTimer -= dt;
    if (this.hudTimer <= 0) {
      this.hudTimer = 0.08;
      this.everestSeen = this.findEverest();
      this.emitHud();
    }
  };

  private handleEvents() {
    const P = this.physics;
    if (P.impact > 0) {
      this.audio.thud(P.impact);
      this.trauma = Math.min(1, this.trauma + P.impact * 0.06);
      this.bobV -= P.impact * 0.02;
      P.impact = 0;
    }
    if (P.landing > 0) {
      this.audio.thud(P.landing * 0.8);
      this.trauma = Math.min(1, this.trauma + P.landing * 0.07);
      this.bobV -= P.landing * 0.12;
      P.landing = 0;
    }
    if (P.shifted) {
      P.shifted = false;
      if (P.rpm > 0.4 && P.speed > 8) {
        this.flame = 0.16;
        this.audio.pop();
      }
    }
    if (P.fell) {
      P.fell = false;
      this.skids.clear();
      this.snapCamera();
      this.events.toast('Recovered to the last checkpoint');
    }
    if (P.passed >= 0) {
      const i = P.passed;
      P.passed = -1;
      this.paintGate(this.world.gates[i], true);
      const final = i === this.world.track.checkpoints.length - 1;
      this.audio.chime(final);
      if (final && this.phase === 'playing') {
        this.finishT = 0;
        this.snapCamera();
        this.setPhase('finished');
      } else if (!final) this.events.toast(`Checkpoint ${i + 1} reached · ${altitudeAt(P.y).toLocaleString()} m`);
    }
  }

  private syncCar(dt: number, input: Input) {
    const P = this.physics;
    const fx = Math.sin(P.heading), fz = Math.cos(P.heading);
    let gp = -Math.atan(P.grade), gr = 0;
    if (P.airborne) gp = this.pitch;
    else if (Math.abs(P.lat) > HALF_W + 1) {
      const hf = this.world.hf;
      gr = Math.atan((hf.get(P.x - fz, P.z + fx) - hf.get(P.x + fz, P.z - fx)) / 2) * -0.8;
    }
    this.pitch = lerp(this.pitch, gp, 1 - Math.exp(-dt * 12));
    this.roll = lerp(this.roll, gr, 1 - Math.exp(-dt * 8));
    this.car.root.position.set(P.x, P.y, P.z);
    this.car.root.rotation.set(this.pitch, P.heading, this.roll, 'YXZ');
    this.car.root.updateMatrixWorld();

    // body on springs: squat, dive and lean
    const accel = clamp((P.forward - this.lastForward) / dt, -16, 16);
    this.lastForward = P.forward;
    const spring = (v: number, vel: number, target: number): [number, number] => {
      const nv = vel + ((target - v) * 90 - vel * 11) * dt;
      return [v + nv * dt, nv];
    };
    const rough = P.airborne ? 0 : P.speed * (P.surface === 'gravel' || P.surface === 'snow' ? 0.0007 : 0.00007);
    const sdt = Math.min(dt, 0.033);
    if (sdt > 0) {
      [this.bob, this.bobV] = spring(this.bob, this.bobV, (Math.random() - 0.5) * rough);
      [this.bodyPitch, this.pitchV] = spring(this.bodyPitch, this.pitchV, clamp(-accel * 0.0028, -0.035, 0.035));
      [this.bodyRoll, this.rollV] = spring(this.bodyRoll, this.rollV, clamp(P.yawRate * P.forward * 0.0032, -0.055, 0.055));
    }
    if (this.lastThrottle > 0 && !input.throttle && P.rpm > 0.62) this.flame = 0.22;
    this.lastThrottle = input.throttle;
    this.flame = Math.max(0, this.flame - dt);
    this.car.animate({
      spin: ((input.handbrake ? 0 : P.forward) * dt) / 0.375,
      steer: P.steer * lerp(0.55, 0.3, smooth(5, 40, P.speed)),
      braking: P.braking || input.handbrake && this.phase === 'playing',
      reversing: P.gear === 'R',
      pitch: this.bodyPitch, roll: this.bodyRoll,
      bob: clamp(this.bob, -0.09, 0.07),
      flame: this.flame, time: this.time,
    });
  }

  private effects(dt: number, input: Input) {
    const P = this.physics;
    const grounded = !P.airborne && P.falling === 0;
    const moving = this.phase === 'playing' || this.phase === 'finished';
    const slide = clamp((Math.abs(P.side) - 1.6) / 6, 0, 1);
    const hb = input.handbrake && P.speed > 5 ? 0.6 : 0;
    const hardBrake = P.braking && P.speed > 16 ? 0.35 : 0;
    const burnout = input.throttle && P.speed > 0.5 && P.speed < 5 && P.forward >= 0 ? 0.25 : 0;
    const strength = Math.max(slide, hb, hardBrake);
    const p = new THREE.Vector3(), v = new THREE.Vector3();
    this.car.wheels.forEach((w, i) => {
      p.set(w.x, 0.02, w.z).applyMatrix4(this.car.root.matrixWorld);
      const rear = !w.front;
      const dry = P.surface === 'asphalt';
      const mark = grounded && moving && (rear ? strength : Math.max(slide * 0.7, hardBrake));
      this.skids.add(i, p, mark ? (mark as number) * (dry ? 0.9 : P.surface === 'gravel' || P.surface === 'snow' ? 0.5 : 0.22) : 0);
      if (!rear || !grounded || !moving) return;
      v.set(P.vx * 0.25 + (Math.random() - 0.5) * 1.6, 0.4 + Math.random(), P.vz * 0.25 + (Math.random() - 0.5) * 1.6);
      p.y += 0.15;
      if (dry) {
        const s = Math.max(slide, hb, burnout);
        if (s > 0.15 && Math.random() < s * dt * 70) this.puffs.emit(p, v, { size: 0.5, alpha: 0.2 * s + 0.03, tone: 0.55, life: 1.1, grow: 2, gravity: -0.5 });
      } else if ((P.surface === 'wet' || P.surface === 'puddle') && P.speed > 5) {
        const amt = Math.min(1, P.speed / 25) * (P.surface === 'puddle' ? 1 : 0.4);
        v.y += P.speed * (P.surface === 'puddle' ? 0.09 : 0.03);
        if (Math.random() < amt * dt * 90) this.puffs.emit(p, v, { size: 0.35, alpha: 0.3, tone: 0.75, life: 0.6, grow: 2.2, gravity: 8 });
      } else if ((P.surface === 'gravel' || P.surface === 'snow') && P.speed > 4 && Math.random() < dt * 45) {
        this.puffs.emit(p, v, { size: 0.7, alpha: 0.3, tone: P.surface === 'snow' ? 0.85 : 0.3, life: 1.1, grow: 2, gravity: 0.4 });
      }
    });
    this.puffs.update(dt);
    if (grounded && slide > 0.3) this.trauma = Math.max(this.trauma, slide * 0.22);
    const su = (this.snow.material as THREE.ShaderMaterial).uniforms;
    su.uCam.value.copy(this.camera.position);
    su.uAmount.value = smooth(120, 270, P.y) * 0.85;
  }

  private updateCamera(dt: number) {
    const P = this.physics;
    const cam = this.camera;
    const carPos = this.car.root.position;
    const fwd = new THREE.Vector3(Math.sin(P.heading), 0, Math.cos(P.heading));
    const toE = EVEREST.clone().sub(carPos).setY(0).normalize();
    const snap = this.camPos.lengthSq() === 0;
    let fov = 62;
    const desired = new THREE.Vector3(), look = new THREE.Vector3();

    if (this.phase === 'ready' || this.phase === 'loading') {
      const a = Math.sin(this.time * 0.11) * 0.55 + 0.5;
      const dir = toE.clone().applyAxisAngle(UP, a);
      desired.copy(carPos).addScaledVector(dir, -8.2).add(new THREE.Vector3(0, 2.3, 0));
      look.copy(carPos).addScaledVector(dir, 12).add(new THREE.Vector3(0, 3.2, 0));
      fov = 58;
    } else if (this.phase === 'finished') {
      const k = smooth(1.5, 12, this.finishT);
      const side = new THREE.Vector3(-toE.z, 0, toE.x);
      desired.copy(carPos).addScaledVector(toE, lerp(-13, -11.5, k)).addScaledVector(side, lerp(5.5, -3, k)).add(new THREE.Vector3(0, lerp(2.6, 4, k), 0));
      look.copy(desired).addScaledVector(toE, 20).add(new THREE.Vector3(0, lerp(1.8, 2.3, k), 0));
      fov = lerp(58, 55, k);
    } else if (this.camMode === 'Hood') {
      desired.set(0, 1.56, 0.76).applyMatrix4(this.car.root.matrixWorld);
      look.set(0, 1.5, 12).applyMatrix4(this.car.root.matrixWorld);
      fov = 68 + smooth(10, 45, P.speed) * 9;
    } else {
      // follow a blend of heading and velocity so drifts stay readable
      const want = fwd.clone();
      if (P.forward > 4) want.addScaledVector(new THREE.Vector3(P.vx, 0, P.vz).normalize(), 0.9).normalize();
      if (snap) this.camDir.copy(fwd);
      else this.camDir.lerp(want, 1 - Math.exp(-dt * 4.2)).normalize();
      if (this.camMode === 'Chase') {
        desired.copy(carPos).addScaledVector(this.camDir, -7.1).add(new THREE.Vector3(0, 2.75, 0));
        look.copy(carPos).addScaledVector(this.camDir, 5).add(new THREE.Vector3(0, 1.25 + Math.tan(-this.pitch) * 4, 0));
        fov = 62 + smooth(10, 45, P.speed) * 12;
      } else {
        // wide cinematic shot that keeps Everest in the frame when it lies ahead
        const ahead = smooth(-0.3, 0.6, this.camDir.dot(toE));
        const dir = this.camDir.clone().lerp(toE, ahead * 0.55).normalize();
        const side = new THREE.Vector3(-dir.z, 0, dir.x);
        desired.copy(carPos).addScaledVector(dir, -11.5).addScaledVector(side, 3.4 + Math.sin(this.time * 0.17) * 1.8).add(new THREE.Vector3(0, 3.6, 0));
        look.copy(carPos).addScaledVector(dir, 9).add(new THREE.Vector3(0, 2.6 + ahead * 1.6, 0));
        fov = 66;
      }
    }

    if (snap) {
      this.camPos.copy(desired);
      this.camLook.copy(look);
    } else if (this.camMode === 'Hood' && this.phase === 'playing') {
      this.camPos.copy(desired);
      this.camLook.copy(look);
    } else {
      const k = 1 - Math.exp(-dt * (this.phase === 'finished' ? 2 : 9));
      this.camPos.lerp(desired, k);
      this.camLook.lerp(look, 1 - Math.exp(-dt * 12));
    }
    if (this.camMode !== 'Hood' || this.phase !== 'playing') this.avoidClipping(carPos);

    cam.position.copy(this.camPos);
    this.trauma = Math.max(0, this.trauma - dt * 1.4);
    const sh = this.trauma * this.trauma + smooth(25, 50, P.speed) * 0.012;
    cam.lookAt(this.camLook);
    if (dt > 0 && sh > 0) {
      const t = this.time * 37;
      cam.position.x += Math.sin(t * 1.3) * sh * 0.12;
      cam.position.y += Math.sin(t * 1.7 + 2) * sh * 0.1;
      cam.rotateZ(Math.sin(t) * sh * 0.025);
    }
    if (Math.abs(cam.fov - fov) > 0.05) {
      cam.fov = snap ? fov : lerp(cam.fov, fov, 1 - Math.exp(-dt * 5));
      cam.updateProjectionMatrix();
    }
  }

  /** Pull the camera in or lift it so it never passes through rock, road or boulders. */
  private avoidClipping(car: THREE.Vector3) {
    const hf = this.world.hf;
    const from = car.clone().add(new THREE.Vector3(0, 1.4, 0));
    const to = this.camPos;
    const p = new THREE.Vector3();
    for (let i = 2; i <= 10; i++) {
      p.lerpVectors(from, to, i / 10);
      if (hf.get(p.x, p.z) + 0.55 > p.y) {
        const need = hf.get(p.x, p.z) + 0.55 - p.y;
        if (need > 1.6) {
          to.lerpVectors(from, to, Math.max(0.25, (i - 1.5) / 10));
          break;
        }
        to.y += (need * 10) / i;
      }
    }
    for (const c of this.world.colliders) {
      if (c.r < 0.8) continue;
      const d = Math.hypot(c.x - to.x, c.z - to.z);
      if (d < c.r + 0.6) to.y = Math.max(to.y, hf.get(c.x, c.z) + c.r * 1.4 + 0.5);
    }
    const i = this.world.track.nearest(to.x, to.z, 12);
    if (i >= 0) {
      const s = this.world.track.samples[i];
      if (Math.abs(s.y - car.y) < 5) to.y = Math.max(to.y, s.y + 0.9);
    }
    to.y = Math.max(to.y, hf.get(to.x, to.z) + 0.7);
  }

  private findEverest() {
    const summit = EVEREST.clone().setY(EVEREST.y - 40);
    const p = summit.clone().project(this.camera);
    if (p.z > 1 || Math.abs(p.x) > 0.92 || p.y > 1.12 || p.y < -0.9) return null;
    const o = this.camera.position;
    for (let i = 1; i < 90; i++) {
      const t = (i / 90) ** 2 * 0.45;
      const x = lerp(o.x, summit.x, t), y = lerp(o.y, summit.y, t), z = lerp(o.z, summit.z, t);
      if (Math.abs(x) < 560 && z > -1400 && z < 520 && this.world.hf.get(x, z) > y) return null;
    }
    return { x: p.x * 0.5 + 0.5, y: 0.5 - p.y * 0.5 };
  }

  private render(dt: number) {
    const P = this.physics;
    const carPos = this.car.root.position;
    // keep the shadow box centred ahead of the car, snapped to avoid shimmer
    const fwd = new THREE.Vector3();
    this.camera.getWorldDirection(fwd);
    const c = carPos.clone().addScaledVector(fwd.setY(0).normalize(), 36);
    const texel = 140 / this.sun.shadow.mapSize.x;
    const right = new THREE.Vector3().crossVectors(UP, SUN_DIR).normalize();
    const up = new THREE.Vector3().crossVectors(SUN_DIR, right);
    const a = Math.round(c.dot(right) / texel) * texel, b = Math.round(c.dot(up) / texel) * texel, d = c.dot(SUN_DIR);
    c.set(0, 0, 0).addScaledVector(right, a).addScaledVector(up, b).addScaledVector(SUN_DIR, d);
    this.sun.target.position.copy(c);
    this.sun.position.copy(c).addScaledVector(SUN_DIR, 300);

    const normal = new THREE.Vector3(0, 1, 0).applyEuler(new THREE.Euler(this.pitch, P.heading, this.roll, 'YXZ'));
    const point = new THREE.Vector3(P.x, P.y + 0.02, P.z);
    this.fogBase = lerp(this.fogBase, carPos.y - 75, this.camPos.lengthSq() && this.fogBase ? 1 - Math.exp(-dt) : 1);
    this.world.sky.position.copy(this.camera.position);
    this.world.cull(this.camera.position, this.quality === 'low' ? 0.55 : this.quality === 'medium' ? 0.85 : 1.4);
    const contact = this.car.root.getObjectByName('contact')!;
    contact.visible = !P.airborne;
    this.pipeline.render({
      camera: this.camera,
      car: this.car.root,
      reflPoint: point,
      reflNormal: normal,
      hideInReflection: [this.world.road, this.skids.mesh, this.puffs.points, this.snow, contact, ...this.world.detail.map((d) => d.mesh)],
      speedBlur: this.phase === 'playing' ? smooth(14, 46, P.speed) * 0.85 * clamp(1 / (dt * 60), 0.4, 1.2) : 0,
      fogBase: this.fogBase,
    });
  }

  private emitHud() {
    const P = this.physics, t = this.world.track;
    const finish = t.checkpoints[t.checkpoints.length - 1];
    this.events.hud({
      speed: Math.round(P.speed * 3.6),
      gear: P.gear,
      rpm: P.rpm,
      altitude: altitudeAt(P.y),
      progress: clamp((P.s - 8) / (finish - 8), 0, 1),
      remaining: Math.max(0, Math.round(finish - P.s)),
      checkpoint: P.nextCp,
      total: t.checkpoints.length,
      time: this.raceTime,
      camera: this.camMode,
      lights: this.car.headlights,
      surface: P.surface,
      everest: this.everestSeen,
      drifting: P.drifting,
      car: [P.x, P.z, P.heading],
      fps: Math.round(this.fps),
    });
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this.resize);
    window.removeEventListener('keydown', this.keyDown);
    window.removeEventListener('keyup', this.keyUp);
    window.removeEventListener('blur', this.blur);
    this.audio.dispose();
    this.pipeline.dispose();
    this.renderer.dispose();
  }
}
