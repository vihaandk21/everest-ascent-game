/** Fully synthesised engine, tyre, wind, brake, turbo and impact audio. */
export class Audio {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private noiseBuf!: AudioBuffer;
  private osc: OscillatorNode[] = [];
  private engineGain!: GainNode;
  private engineFilter!: BiquadFilterNode;
  private loops: Record<string, { g: GainNode; f: BiquadFilterNode }> = {};
  private turbo!: OscillatorNode;
  private turboGain!: GainNode;
  private squeal!: OscillatorNode;
  private squealGain!: GainNode;
  private boost = 0;

  start() {
    if (this.ctx) { void this.ctx.resume(); return; }
    const ctx = (this.ctx = new AudioContext());
    this.master = ctx.createGain();
    this.master.gain.value = 0.55;
    this.master.connect(ctx.createDynamicsCompressor()).connect(ctx.destination);
    this.noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) curve[i] = Math.tanh((i / 128 - 1) * 2.6);
    shaper.curve = curve;
    shaper.connect(this.engineFilter).connect(this.engineGain).connect(this.master);
    for (const [type, vol] of [['sawtooth', 0.5], ['square', 0.28], ['triangle', 0.55]] as const) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = type;
      g.gain.value = vol;
      o.connect(g).connect(shaper);
      o.start();
      this.osc.push(o);
    }
    const loop = (name: string, type: BiquadFilterType, freq: number, q: number) => {
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      src.loop = true;
      const f = ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = q;
      const g = ctx.createGain();
      g.gain.value = 0;
      src.connect(f).connect(g).connect(this.master);
      src.start(0, Math.random());
      this.loops[name] = { g, f };
    };
    loop('wind', 'lowpass', 500, 0.6);
    loop('road', 'bandpass', 180, 0.8);
    loop('skid', 'bandpass', 1500, 5);
    loop('gravel', 'bandpass', 900, 0.9);
    loop('spray', 'highpass', 2600, 0.7);
    loop('exhaust', 'lowpass', 220, 4);
    const tone = (type: OscillatorType) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = type;
      g.gain.value = 0;
      o.connect(g).connect(this.master);
      o.start();
      return [o, g] as const;
    };
    [this.turbo, this.turboGain] = tone('sine');
    [this.squeal, this.squealGain] = tone('triangle');
  }

  private set(p: AudioParam, v: number, tc = 0.05) {
    p.setTargetAtTime(v, this.ctx!.currentTime, tc);
  }

  update(dt: number, s: { rpm: number; throttle: number; speed: number; skid: number; surface: string; braking: boolean; altitude: number }) {
    if (!this.ctx) return;
    const f = 34 + s.rpm * 150;
    this.set(this.osc[0].frequency, f);
    this.set(this.osc[1].frequency, f * 0.5 + 0.7);
    this.set(this.osc[2].frequency, f * 1.51);
    this.set(this.engineFilter.frequency, 300 + s.rpm * 1500 + s.throttle * 900);
    this.set(this.engineGain.gain, 0.085 + s.throttle * 0.075 + s.rpm * 0.03);
    const sp = Math.min(1, s.speed / 45);
    this.set(this.loops.wind.g.gain, sp * sp * 0.4 + s.altitude * 0.07, 0.2);
    this.set(this.loops.wind.f.frequency, 350 + sp * 900);
    this.set(this.loops.road.g.gain, sp * 0.22);
    const gravel = s.surface === 'gravel' || s.surface === 'snow';
    this.set(this.loops.gravel.g.gain, gravel ? sp * 0.55 : 0);
    this.set(this.loops.spray.g.gain, s.surface === 'wet' || s.surface === 'puddle' ? sp * (s.surface === 'puddle' ? 0.5 : 0.2) : 0);
    const dry = s.surface === 'asphalt';
    this.set(this.loops.skid.g.gain, s.skid * (dry ? 0.32 : 0.1), 0.04);
    this.set(this.loops.exhaust.g.gain, s.throttle * 0.16 * (0.5 + s.rpm));
    const squeal = dry && s.braking && s.speed > 14 ? 0.018 : 0;
    this.set(this.squeal.frequency, 2100 + s.speed * 9);
    this.set(this.squealGain.gain, squeal + (dry ? s.skid * 0.022 : 0));
    this.boost += ((s.throttle * s.rpm) - this.boost) * Math.min(1, dt * 1.8);
    this.set(this.turbo.frequency, 1200 + this.boost * 3600);
    this.set(this.turboGain.gain, this.boost * this.boost * 0.016);
    if (this.boost > 0.45 && s.throttle === 0) {
      this.burst(3200, 0.22, 0.14, 'bandpass'); // blow-off valve
      this.boost = 0;
    }
  }

  private burst(freq: number, vol: number, dur: number, type: BiquadFilterType = 'lowpass') {
    const ctx = this.ctx;
    if (!ctx) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(0, Math.random(), dur);
  }

  thud(strength: number) {
    this.burst(420, Math.min(0.9, strength * 0.07), 0.3);
    this.burst(2600, Math.min(0.3, strength * 0.02), 0.12, 'bandpass');
  }

  pop() {
    this.burst(900, 0.35, 0.08);
  }

  chime(final = false) {
    const ctx = this.ctx;
    if (!ctx) return;
    (final ? [523, 659, 784, 1047] : [660, 990]).forEach((f, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = f;
      const t = ctx.currentTime + i * 0.12;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.18, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t + (final ? 1.4 : 0.6));
      o.connect(g).connect(this.master);
      o.start(t);
      o.stop(t + 1.5);
    });
  }

  suspend() { void this.ctx?.suspend(); }
  resume() { void this.ctx?.resume(); }
  dispose() { void this.ctx?.close(); this.ctx = null; }
}
