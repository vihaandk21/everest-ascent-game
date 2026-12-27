import { clamp, lerp, smooth } from './noise';
import { HALF_W, SHOULDER, wetnessAt } from './track';
import type { World, Collider } from './world';

export interface Input { throttle: number; brake: number; steer: number; handbrake: boolean }
export type Surface = 'asphalt' | 'wet' | 'puddle' | 'gravel' | 'snow';

export class Physics {
  x = 0; y = 0; z = 0; vx = 0; vz = 0; vy = 0;
  heading = 0; yawRate = 0; steer = 0;
  hint = 0;
  s = 0; lat = 0;
  safeS = 8;
  speed = 0; forward = 0; side = 0;
  gear = 'N'; rpm = 0.1;
  surface: Surface = 'asphalt';
  airborne = false;
  falling = 0;
  braking = false;
  drifting = false;
  nextCp = 0;
  grade = 0;
  // one-shot events consumed by the game
  impact = 0;
  landing = 0;
  shifted = false;
  passed = -1;
  fell = false;
  private colliders = new Map<string, Collider[]>();

  constructor(private world: World) {
    for (const c of world.colliders) {
      const k = `${Math.floor(c.x / 8)},${Math.floor(c.z / 8)}`;
      if (!this.colliders.has(k)) this.colliders.set(k, []);
      this.colliders.get(k)!.push(c);
    }
    this.place(8);
  }

  place(s: number) {
    const t = this.world.track;
    const sm = t.sampleAt(s);
    const p = t.point(s, 0);
    this.x = p.x; this.y = p.y; this.z = p.z;
    this.heading = Math.atan2(sm.tx, sm.tz);
    this.vx = this.vz = this.vy = this.yawRate = this.steer = 0;
    this.hint = Math.round(s / 2);
    this.s = this.safeS = s;
    this.lat = 0;
    this.falling = 0;
    this.airborne = false;
    this.forward = this.side = this.speed = 0;
  }

  restart() {
    this.nextCp = 0;
    this.place(8);
  }

  checkpointS() {
    return this.nextCp > 0 ? this.world.track.checkpoints[this.nextCp - 1] + 3 : 8;
  }

  step(dt: number, input: Input) {
    const t = this.world.track, hf = this.world.hf;
    let hit = t.locate(this.x, this.z, this.hint);
    this.hint = hit.i;
    const sm = t.samples[hit.i];
    const alat = Math.abs(hit.lat);

    // surface and grip
    let mu = 1, drag = 0.25;
    this.surface = 'asphalt';
    if (alat > HALF_W + 0.1) {
      this.surface = hit.y > 190 ? 'snow' : 'gravel';
      mu = hit.y > 190 ? 0.55 : 0.68;
      drag = 1.1;
    } else {
      const w = wetnessAt(hit.s, hit.lat);
      if (w.puddle > 0.5) { this.surface = 'puddle'; mu = 0.5; drag = 1.0; }
      else if (w.wet > 0.5) { this.surface = 'wet'; mu = 0.66; }
    }
    for (const b of this.world.snowbank)
      if (hit.s > b.from && hit.s < b.to && hit.lat * b.side > HALF_W + 0.5) { drag = 7; mu = 0.45; this.surface = 'snow'; }

    let fx = Math.sin(this.heading), fz = Math.cos(this.heading);
    let vf = this.vx * fx + this.vz * fz;
    let vs = this.vx * -fz + this.vz * fx; // + = sliding right
    const spd = Math.hypot(this.vx, this.vz);
    const onRoad = alat < HALF_W + SHOULDER;
    this.grade = onRoad
      ? hit.slope * (fx * sm.tx + fz * sm.tz)
      : (hf.get(this.x + fx * 1.5, this.z + fz * 1.5) - hf.get(this.x - fx * 1.5, this.z - fz * 1.5)) / 3;

    // longitudinal forces
    const grounded = !this.airborne && this.falling === 0;
    let a = 0;
    this.braking = false;
    if (grounded) {
      if (input.throttle > 0) {
        if (vf < -0.6) { a += 12 * mu; this.braking = true; }
        else a += Math.min(8.6 * (1 - Math.pow(Math.max(0, vf) / 53, 2)), mu * 10) * input.throttle;
      }
      if (input.brake > 0) {
        if (vf > 0.6) { a -= 14 * Math.max(0.55, mu) * input.brake; this.braking = true; }
        else a -= 4.5 * input.brake * (1 - clamp(-vf / 11, 0, 1));
      }
      const parked = !input.throttle && !input.brake && spd < 1.2;
      if (!parked) a -= 9.81 * Math.sin(Math.atan(this.grade)) * 1.3;
      a -= Math.sign(vf) * (drag + 0.0011 * vf * vf + (input.handbrake ? 5 * mu : 0)) * Math.min(1, Math.abs(vf) * 2);
      if (parked) vf *= Math.exp(-3 * dt);
      vf += a * dt;
    }

    // steering
    this.steer += (input.steer - this.steer) * Math.min(1, dt * (input.steer === 0 ? 10 : 6));
    const maxAngle = lerp(0.62, 0.15, smooth(4, 42, Math.abs(vf)));
    let yawT = (vf / 2.64) * Math.tan(this.steer * maxAngle);
    let limit = (mu * 12.5) / Math.max(5, Math.abs(vf));
    if (input.handbrake && Math.abs(vf) > 5) { yawT *= 1.7; limit *= 2.1; }
    yawT = clamp(yawT, -limit, limit);
    const slip = Math.atan2(vs, Math.abs(vf) + 0.5);
    // counter-rotate automatically if the slide gets too deep
    if (Math.abs(slip) > 0.75 && spd > 5) yawT += -Math.sign(slip) * (Math.abs(slip) - 0.75) * 4;
    if (grounded) this.yawRate += (yawT - this.yawRate) * Math.min(1, dt * (input.handbrake ? 5 : 9));
    this.vx = fx * vf - fz * vs;
    this.vz = fz * vf + fx * vs;
    this.heading += this.yawRate * dt;

    // lateral grip
    fx = Math.sin(this.heading); fz = Math.cos(this.heading);
    vf = this.vx * fx + this.vz * fz;
    vs = this.vx * -fz + this.vz * fx;
    if (grounded) {
      let grip = 9.5 * mu * mu + 0.8;
      if (input.handbrake) grip = 1.15 * mu;
      else if (Math.abs(vs) > 3.5 && Math.abs(input.steer) > 0.3) grip *= 0.45;
      const before = Math.abs(vs);
      vs *= Math.exp(-grip * dt);
      // keep some momentum while drifting on the throttle
      if (input.throttle > 0 && vf > 3) vf += (before - Math.abs(vs)) * 0.35;
    }
    this.vx = fx * vf - fz * vs;
    this.vz = fz * vf + fx * vs;
    this.drifting = grounded && Math.abs(vs) > 2.6 && spd > 6;

    const px = this.x, pz = this.z;
    this.x += this.vx * dt;
    this.z += this.vz * dt;

    hit = t.locate(this.x, this.z, this.hint);
    this.hint = hit.i;
    if (this.falling === 0) this.collide(hit, px, pz);
    hit = t.locate(this.x, this.z, this.hint);
    this.s = hit.s;
    this.lat = hit.lat;

    // vertical motion
    const off = Math.abs(hit.lat);
    let ground: number;
    if (off < HALF_W + SHOULDER) ground = hit.y + 0.04 * Math.max(0, 1 - (hit.lat / HALF_W) ** 2);
    else ground = lerp(hit.y, hf.get(this.x, this.z), smooth(HALF_W + SHOULDER, HALF_W + SHOULDER + 1.5, off));
    if ((off > HALF_W + 3 && ground < hit.y - 3.5) || off > 26) this.falling += dt;
    this.vy -= 15 * dt;
    let ny = this.y + this.vy * dt;
    if (ny <= ground + 0.02) {
      if (this.vy < -6 && this.airborne) this.landing = -this.vy;
      this.vy = clamp((ground - this.y) / dt, -14, 14);
      ny = ground;
      this.airborne = false;
    } else this.airborne = ny > ground + 0.18;
    this.y = ny;
    if (this.falling > 1.3 || this.y < hit.y - 45) {
      this.fell = true;
      this.place(this.checkpointS());
      return;
    }

    if (this.falling === 0 && !this.airborne && off < HALF_W) this.safeS = hit.s;

    const cp = t.checkpoints[this.nextCp];
    if (cp !== undefined && hit.s >= cp - 0.5 && hit.s < cp + 90 && off < HALF_W + 3) {
      this.passed = this.nextCp;
      this.nextCp++;
    }

    this.forward = vf;
    this.side = vs;
    this.speed = Math.hypot(this.vx, this.vz);
    const tops = [0, 10, 18, 26, 34, 42, 55];
    let g = 1;
    while (g < 6 && Math.abs(vf) > tops[g]) g++;
    const gear = vf < -0.6 ? 'R' : Math.abs(vf) < 0.6 && !input.throttle ? 'N' : String(g);
    if (gear !== this.gear && Number(gear) > Number(this.gear)) this.shifted = true;
    this.gear = gear;
    const lo = g === 1 ? 0 : tops[g - 1] * 0.72;
    let rpm = 0.14 + 0.82 * clamp((Math.abs(vf) - lo) / (tops[g] - lo), 0, 1);
    if (input.throttle && spd < 3) rpm = 0.45;
    if (this.airborne && input.throttle) rpm = 0.95;
    this.rpm += (rpm - this.rpm) * Math.min(1, dt * 12);
  }

  private collide(hit: { i: number; lat: number; y: number }, px: number, pz: number) {
    const t = this.world.track;
    const sm = t.samples[hit.i];
    const side = Math.sign(hit.lat) || 1;
    const barred = side < 0 ? sm.barL : sm.barR;
    const lim = HALF_W + 0.05;
    const nx = sm.rx * side, nz = sm.rz * side;
    const bounce = (ox: number, oz: number, depth: number, restitution: number) => {
      this.x -= ox * depth;
      this.z -= oz * depth;
      const vn = this.vx * ox + this.vz * oz;
      if (vn > 0) {
        this.vx -= ox * vn * (1 + restitution);
        this.vz -= oz * vn * (1 + restitution);
        const loss = 1 - Math.min(0.35, vn * 0.02);
        this.vx *= loss;
        this.vz *= loss;
        if (vn > 1.2) this.impact = Math.max(this.impact, vn);
        this.yawRate *= 0.6;
      }
    };
    const over = Math.abs(hit.lat) - lim;
    if (barred && over > 0 && over < 3) {
      bounce(nx, nz, over, 0.3);
      // ease the nose back along the rail
      let tang = Math.atan2(sm.tx, sm.tz);
      if (Math.cos(this.heading - tang) < 0) tang += Math.PI;
      const d = Math.atan2(Math.sin(tang - this.heading), Math.cos(tang - this.heading));
      this.heading += d * 0.04;
    } else if (Math.abs(hit.lat) > HALF_W + SHOULDER + 0.8 && this.world.hf.get(this.x, this.z) > hit.y + 1.1) {
      // rock face
      const vn = this.vx * nx + this.vz * nz;
      if (vn > 0) bounce(nx, nz, 0, 0.35);
      this.x = px - nx * 0.04;
      this.z = pz - nz * 0.04;
    }
    const fx = Math.sin(this.heading), fz = Math.cos(this.heading);
    for (const off of [1.25, -1.25]) {
      const cx = this.x + fx * off, cz = this.z + fz * off;
      const gx = Math.floor(cx / 8), gz = Math.floor(cz / 8);
      for (let j = -1; j <= 1; j++)
        for (let i = -1; i <= 1; i++)
          for (const c of this.colliders.get(`${gx + i},${gz + j}`) ?? []) {
            const dx = c.x - (this.x + fx * off), dz = c.z - (this.z + fz * off);
            const d = Math.hypot(dx, dz), min = c.r + 0.9;
            if (d < min && d > 0.001) bounce(dx / d, dz / d, min - d, 0.3);
          }
    }
  }
}
