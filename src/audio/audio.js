// Procedural motorsport audio (Web Audio API): no sample files.
// Player engine: harmonic oscillator stack keyed to firing frequency, throttle-dependent filter & drive,
// turbo whine, exhaust crackle on lift, gear-shift cut. Plus tyre squeal, lock-up, wind, kerb rumble,
// impacts, and spatialised AI engines with doppler.

export class AudioEngine {
  constructor() {
    this.ctx = null; this.enabled = false; this.volume = 0.8;
  }

  // must be called from a user gesture (iOS/Android autoplay policy)
  async unlock() {
    if (!this.ctx) {
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch { /* older iOS */ }
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC({ latencyHint: 'interactive' });
      this.build();
    }
    if (this.ctx.state !== 'running') await this.ctx.resume();
    this.enabled = true;
  }

  suspend() { if (this.ctx && this.ctx.state === 'running') this.ctx.suspend(); }
  resume() { if (this.ctx && this.enabled) this.ctx.resume(); }

  setVolume(v) { this.volume = v; if (this.master) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05); }

  noiseBuffer(sec, color) {
    const ctx = this.ctx, len = ctx.sampleRate * sec, b = ctx.createBuffer(1, len, ctx.sampleRate), d = b.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      if (color === 'brown') { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; } else d[i] = w;
    }
    return b;
  }

  build() {
    const ctx = this.ctx;
    this.master = ctx.createGain(); this.master.gain.value = this.volume;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 4; comp.attack.value = 0.004; comp.release.value = 0.2;
    this.master.connect(comp).connect(ctx.destination);
    this.white = this.noiseBuffer(2, 'white');
    this.brown = this.noiseBuffer(3, 'brown');
    const loopNoise = (buf) => { const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.start(); return s; };
    const filt = (type, f, q) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; return b; };
    const gain = (v = 0) => { const g = ctx.createGain(); g.gain.value = v; return g; };

    // ---------- player engine ----------
    const eng = gain(0);
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) { const x = i / 512 - 1; curve[i] = Math.tanh(x * 2.6); }
    shaper.curve = curve; shaper.oversample = '2x';
    const lp = filt('lowpass', 2000, 0.9);
    const peak = ctx.createBiquadFilter(); peak.type = 'peaking'; peak.Q.value = 1.4; peak.gain.value = 6;
    const pre = gain(0.6);
    pre.connect(shaper).connect(lp).connect(peak).connect(eng).connect(this.master);

    // harmonic-rich periodic wave approximating a V6 firing pulse
    const N = 24, re = new Float32Array(N), im = new Float32Array(N);
    for (let k = 1; k < N; k++) im[k] = (1 / Math.pow(k, 0.85)) * (k % 3 === 0 ? 1.6 : 1) * (k % 2 ? 1 : 0.7);
    const wave = ctx.createPeriodicWave(re, im);
    this.wave = wave;
    const mk = (type, mult, g0) => {
      const o = ctx.createOscillator();
      if (type === 'custom') o.setPeriodicWave(wave); else o.type = type;
      const g = gain(g0);
      o.connect(g).connect(pre); o.start();
      return { o, g, mult };
    };
    this.engOsc = [mk('custom', 1.0, 0.55), mk('sawtooth', 0.5, 0.22), mk('sawtooth', 2.0, 0.12), mk('square', 1.5, 0.06), mk('triangle', 3.0, 0.05)];
    this.engOsc2 = mk('custom', 1.0, 0.18);
    const raspBp = filt('bandpass', 2000, 2.2), raspG = gain(0);
    loopNoise(this.white).connect(raspBp).connect(raspG).connect(eng);
    const turbo = ctx.createOscillator(); turbo.type = 'sine'; const turboG = gain(0);
    turbo.connect(turboG).connect(this.master); turbo.start();
    const ers = ctx.createOscillator(); ers.type = 'sawtooth'; const ersF = filt('bandpass', 800, 8), ersG = gain(0);
    ers.connect(ersF).connect(ersG).connect(this.master); ers.start();
    Object.assign(this, { eng, lp, peak, pre, raspBp, raspG, turbo, turboG, ers, ersF, ersG });

    // ---------- tyres & environment ----------
    const sqBp = filt('bandpass', 1100, 9), sqBp2 = filt('bandpass', 2300, 6), sqG = gain(0);
    const sq = loopNoise(this.white); sq.connect(sqBp).connect(sqG); sq.connect(sqBp2).connect(sqG); sqG.connect(this.master);
    const lkBp = filt('bandpass', 650, 4), lkG = gain(0);
    loopNoise(this.white).connect(lkBp).connect(lkG).connect(this.master);
    const windLp = filt('lowpass', 600, 0.7), windG = gain(0);
    loopNoise(this.brown).connect(windLp).connect(windG).connect(this.master);
    const roadG = gain(0);
    loopNoise(this.white).connect(filt('lowpass', 220, 0.7)).connect(roadG).connect(this.master);
    const kerb = ctx.createOscillator(); kerb.type = 'square'; const kerbG = gain(0);
    kerb.connect(filt('lowpass', 180, 0.7)).connect(kerbG).connect(this.master); kerb.start();
    const dirtG = gain(0);
    loopNoise(this.white).connect(filt('bandpass', 400, 0.7)).connect(dirtG).connect(this.master);
    const crowdG = gain(0);
    loopNoise(this.brown).connect(filt('bandpass', 900, 0.5)).connect(crowdG).connect(this.master);
    Object.assign(this, { sqG, sqBp, lkG, windG, windLp, roadG, kerb, kerbG, dirtG, crowdG });

    // ---------- AI engines (3 nearest, spatialised) ----------
    this.voices = [];
    for (let i = 0; i < 3; i++) {
      const o = ctx.createOscillator(); o.setPeriodicWave(wave);
      const o2 = ctx.createOscillator(); o2.type = 'sawtooth';
      const f = filt('lowpass', 2500, 0.7), g = gain(0), g2 = gain(0.3);
      const p = ctx.createPanner(); p.panningModel = 'equalpower'; p.distanceModel = 'inverse'; p.refDistance = 6; p.rolloffFactor = 1.3; p.maxDistance = 400;
      o.connect(f); o2.connect(g2).connect(f); f.connect(g).connect(p).connect(this.master);
      o.start(); o2.start();
      this.voices.push({ o, o2, f, g, p, prevDist: null });
    }
    this.lastGear = 1; this.cutUntil = 0; this.crackleCool = 0; this.prevThrottle = 0;
  }

  update(dt, s) {
    if (!this.ctx || !this.enabled) return;
    const t = this.ctx.currentTime, k = 0.03;
    const rpm = s.rpm, thr = s.throttle, spd = s.speed;
    const mute = s.paused ? 0 : 1;
    const f0 = rpm / 60 * 3 / 2;
    if (s.gear !== this.lastGear) { this.cutUntil = t + 0.045; if (s.gear > this.lastGear) this.shiftClick(); this.lastGear = s.gear; }
    const cut = t < this.cutUntil ? 0.25 : 1;
    const load = 0.35 + 0.65 * thr;
    for (const v of this.engOsc) v.o.frequency.setTargetAtTime(f0 * v.mult, t, 0.012);
    this.engOsc2.o.frequency.setTargetAtTime(f0 * 1.006, t, 0.012);
    this.lp.frequency.setTargetAtTime(700 + thr * 5200 + rpm * 0.25, t, k);
    this.peak.frequency.setTargetAtTime(f0 * 4, t, k);
    this.pre.gain.setTargetAtTime(0.35 + thr * 0.75, t, k);
    this.eng.gain.setTargetAtTime((s.inCockpit ? 0.42 : 0.34) * load * cut * mute, t, 0.02);
    this.raspBp.frequency.setTargetAtTime(f0 * 6, t, k);
    this.raspG.gain.setTargetAtTime(0.12 * thr * (rpm / 12500), t, k);
    this.turbo.frequency.setTargetAtTime(2400 + rpm * 0.42, t, 0.05);
    this.turboG.gain.setTargetAtTime(0.012 * thr * Math.max(0, (rpm - 6000) / 6500) * mute, t, 0.08);
    this.ers.frequency.setTargetAtTime(spd * 32 + 200, t, 0.05);
    this.ersF.frequency.setTargetAtTime(spd * 64 + 400, t, 0.05);
    this.ersG.gain.setTargetAtTime((s.ersOn ? 0.03 : 0.008 * thr) * mute, t, 0.1);
    this.crackleCool -= dt;
    if (!s.paused) {
      if (this.prevThrottle - thr > 0.5 && rpm > 8500 && this.crackleCool <= 0) { this.crackle(); this.crackleCool = 0.4; }
      if (thr < 0.1 && rpm > 9000 && Math.random() < dt * 6) this.pop(0.08);
    }
    this.prevThrottle = thr;

    const slip = Math.max(0, Math.max(s.slipF, s.slipR) - 1.05);
    const onTarmac = s.surface === 0 || s.surface === 1 ? 1 : 0.2;
    this.sqG.gain.setTargetAtTime(Math.min(0.32, slip * 0.22) * Math.min(1, spd / 8) * onTarmac * mute, t, 0.04);
    this.sqBp.frequency.setTargetAtTime(900 + Math.min(600, slip * 300), t, 0.05);
    this.lkG.gain.setTargetAtTime(Math.min(0.3, s.lockup * 0.35) * Math.min(1, spd / 6) * mute, t, 0.03);
    this.windG.gain.setTargetAtTime(Math.min(0.35, spd * spd / 26000) * (s.inCockpit ? 1.3 : 0.8) * mute, t, 0.1);
    this.windLp.frequency.setTargetAtTime(300 + spd * 14, t, 0.1);
    this.roadG.gain.setTargetAtTime(Math.min(0.12, spd / 700) * mute, t, 0.1);
    this.kerb.frequency.setTargetAtTime(Math.max(18, spd * 0.9), t, 0.05);
    this.kerbG.gain.setTargetAtTime(s.surface === 1 ? Math.min(0.28, spd / 140) * mute : 0, t, 0.02);
    this.dirtG.gain.setTargetAtTime(s.surface >= 2 ? Math.min(0.3, spd / 90) * (s.surface === 3 ? 1 : 0.4) * mute : 0, t, 0.04);
    this.crowdG.gain.setTargetAtTime((s.crowd || 0) * 0.035 * mute, t, 0.5);

    const L = this.ctx.listener;
    if (L.positionX) {
      L.positionX.setTargetAtTime(s.lx, t, 0.02); L.positionY.setTargetAtTime(s.ly, t, 0.02); L.positionZ.setTargetAtTime(s.lz, t, 0.02);
      L.forwardX.setTargetAtTime(s.fx, t, 0.02); L.forwardY.setTargetAtTime(0, t, 0.02); L.forwardZ.setTargetAtTime(s.fz, t, 0.02);
      L.upX.value = 0; L.upY.value = 1; L.upZ.value = 0;
    } else { L.setPosition(s.lx, s.ly, s.lz); L.setOrientation(s.fx, 0, s.fz, 0, 1, 0); }
    const others = s.others || [];
    for (let i = 0; i < this.voices.length; i++) {
      const v = this.voices[i], o = others[i];
      if (!o) { v.g.gain.setTargetAtTime(0, t, 0.1); v.prevDist = null; continue; }
      const dist = Math.hypot(o.x - s.lx, o.z - s.lz);
      const vr = v.prevDist == null ? 0 : (dist - v.prevDist) / Math.max(dt, 1e-3);
      v.prevDist = dist;
      const dopp = Math.max(0.7, Math.min(1.35, 343 / (343 + Math.max(-120, Math.min(120, vr)))));
      const f = o.rpm / 60 * 3 / 2 * dopp;
      v.o.frequency.setTargetAtTime(f, t, 0.03); v.o2.frequency.setTargetAtTime(f * 0.5, t, 0.03);
      v.f.frequency.setTargetAtTime(900 + o.throttle * 3000, t, 0.05);
      v.g.gain.setTargetAtTime((0.12 + 0.18 * o.throttle) * mute, t, 0.05);
      if (v.p.positionX) { v.p.positionX.setTargetAtTime(o.x, t, 0.02); v.p.positionY.setTargetAtTime(0.5, t, 0.02); v.p.positionZ.setTargetAtTime(o.z, t, 0.02); }
      else v.p.setPosition(o.x, 0.5, o.z);
    }
  }

  burst(dur, freq, q, g0, type = 'bandpass') {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const src = ctx.createBufferSource(); src.buffer = this.white;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
    const g = ctx.createGain(); g.gain.setValueAtTime(g0, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random()); src.stop(t + dur + 0.05);
  }
  pop(g = 0.15) { this.burst(0.05, 300 + Math.random() * 500, 1.5, g); }
  crackle() { for (let i = 0; i < 5; i++) setTimeout(() => this.pop(0.12 + Math.random() * 0.1), i * (35 + Math.random() * 60)); }
  shiftClick() { this.burst(0.03, 2400, 3, 0.08); this.burst(0.06, 180, 1, 0.12, 'lowpass'); }
  impact(strength) { this.burst(0.35, 160, 0.8, 0.5 * strength + 0.1, 'lowpass'); this.burst(0.18, 1800, 1.2, 0.25 * strength); }
  beep(freq = 880, dur = 0.12, g0 = 0.12) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime, o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.frequency.value = freq; g.gain.setValueAtTime(g0, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master); o.start(t); o.stop(t + dur + 0.02);
  }
}
