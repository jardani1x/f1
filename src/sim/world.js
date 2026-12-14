// Race world: fixed-step simulation of all cars, track surfaces, barriers,
// car-to-car contact, lap/sector timing, track limits, DRS and race order.
import { Car } from './car.js';
import { AIDriver, buildSpeedProfile } from './ai.js';
import { TrackLocator, pointAt } from '../core/track.js';

export const STEP = 1 / 120;

export const DRS_ZONES = [
  // [detect s fraction, open from, open to] — main straight & back straight
  { detect: 0.88, from: 0.955, to: 0.13 },
  { detect: 0.40, from: 0.43, to: 0.575 },
];

export class World {
  constructor(track, opts) {
    this.t = track;
    this.mode = opts.mode;             // 'race' | 'trial'
    this.laps = opts.laps ?? 3;
    this.time = 0;
    this.raceTime = 0;
    this.state = 'grid';               // grid -> lights -> racing -> finished
    this.lightsTimer = 0; this.lightsOut = 0; this.lightsCount = 0;
    this.entries = [];
    this.events = [];                  // UI events (lap, sector, pen, finish)
    this.finishOrder = [];
    this.tmp = {};
    const diff = opts.difficulty ?? 0.95;
    this.profile = buildSpeedProfile(track, undefined, 0.92);
    const rng = mulberry(opts.seed ?? (Math.random() * 2 ** 31) | 0);

    const total = this.mode === 'race' ? (opts.opponents ?? 7) + 1 : 1;
    const playerSlot = this.mode === 'race' ? Math.min(total - 1, opts.gridSlot ?? Math.floor(total * 0.6)) : 0;
    // pace is dealt independently of grid slot, so quick cars can start behind slow ones
    const pace = Array.from({ length: total }, (_, k) => diff + 0.02 - 0.06 * k / Math.max(1, total - 1));
    for (let i = pace.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pace[i], pace[j]] = [pace[j], pace[i]]; }
    for (let i = 0; i < total; i++) {
      const isPlayer = i === playerSlot;
      const car = new Car();
      const gs = track.grid[i];
      const p = this.mode === 'trial' ? pointAt(track, track.length - 40, 0, {}) : pointAt(track, gs.s, gs.d, {});
      car.reset(p.px, p.pz, p.heading);
      const skill = Math.min(0.995, pace[i]);
      const e = {
        id: i, isPlayer, car,
        ai: isPlayer ? null : new AIDriver(track, this.profile, skill, 1000 + i),
        loc: new TrackLocator(track),
        s: 0, d: 0, crossings: 0, lastS: 0, sectorIdx: 0,
        lapStart: 0, sectorStart: 0, lapTimes: [], sectorTimes: [], curSectors: [],
        bestLap: Infinity, lastLap: null, lapValid: true, finished: false, finishTime: 0,
        progress: 0, position: i + 1, drsAvail: false, drsZone: -1, wallHits: 0, offTrack: false,
        gapAhead: 0, history: [],
      };
      e.loc.locate(car.x, car.z, this.tmp, true);
      e.s = this.tmp.s; e.lastS = e.s; e.d = this.tmp.d;
      this.entries.push(e);
    }
    this.player = this.entries.find(e => e.isPlayer);
    if (this.mode === 'trial') { this.state = 'racing'; }
  }

  startLights() { if (this.state === 'grid') { this.state = 'lights'; this.lightsTimer = 0; this.lightsCount = 0; this.lightsOut = 0.6 + Math.random() * 1.6; } }

  step(dt) {
    this.time += dt;
    const t = this.t, L = t.length;
    if (this.state === 'lights') {
      this.lightsTimer += dt;
      const c = Math.min(5, Math.floor(this.lightsTimer / 0.9));
      if (c !== this.lightsCount) { this.lightsCount = c; this.events.push({ type: 'light', n: c }); }
      if (this.lightsTimer > 4.5 + this.lightsOut) {
        this.state = 'racing'; this.lightsCount = 0; this.raceTime = 0;
        this.events.push({ type: 'go' });
      }
    }
    const held = this.state === 'grid' || this.state === 'lights';
    if (!held) this.raceTime += dt;

    // AI inputs
    for (const e of this.entries) {
      if (!e.ai) continue;
      e.ai.drive(e.car, { s: e.s, d: e.d, i: e.loc.i }, dt, this.entries.filter(o => o !== e), this.raceTime);
      // after the flag keep steering, but slow to a cool-down pace
      if (e.finished) { e.car.throttle = Math.min(e.car.throttle, e.car.u > 38 ? 0 : 0.35); if (e.car.u > 45) e.car.brake = Math.max(e.car.brake, 0.3); }
      if (held) { e.car.brake = 1; e.car.throttle = 0.4; }
      // DRS for AI
      e.car.drsOpen = e.drsAvail && this.inDrsZone(e.s) >= 0 && e.car.brake === 0;
    }

    this.updateTow();
    for (const e of this.entries) {
      const c = e.car;
      if (held) { c.vx = c.vz = 0; c.r = 0; c.rpm += ((4000 + c.throttle * 7500) - c.rpm) * Math.min(1, dt * 8); continue; }
      // surface under the car
      const halfW = t.halfWidth, absd = Math.abs(e.d), side = e.d > 0;
      const i = e.loc.i;
      if (absd <= halfW) { c.surfaceMu = 1; c.surfaceDrag = 0; e.surface = 0; }
      else if (absd <= halfW + t.kerbWidth && (side ? t.kerbL[i] : t.kerbR[i])) { c.surfaceMu = 0.94; c.surfaceDrag = 0.004; e.surface = 1; }
      else if (side ? t.runoffL[i] : t.runoffR[i]) { c.surfaceMu = 0.82; c.surfaceDrag = 0.012; e.surface = 2; }
      else { c.surfaceMu = 0.55; c.surfaceDrag = 0.06; e.surface = 3; }
      c.step(dt);
    }

    this.collideCars();

    for (const e of this.entries) {
      const c = e.car;
      e.loc.locate(c.x, c.z, this.tmp);
      e.s = this.tmp.s; e.d = this.tmp.d;
      // barriers
      const wl = t.wallL[this.tmp.i] - 1.05, wr = t.wallR[this.tmp.i] - 1.05;
      if (e.d > wl || e.d < -wr) {
        const nx = t.tz[this.tmp.i], nz = -t.tx[this.tmp.i];     // left normal
        const sign = e.d > wl ? 1 : -1;                          // which wall
        const pen = sign > 0 ? e.d - wl : -wr - e.d;
        c.x -= nx * pen * sign; c.z -= nz * pen * sign;
        const vn = (c.vx * nx + c.vz * nz) * sign;
        if (vn > 0) {
          const imp = vn * 1.3;
          c.vx -= nx * imp * sign; c.vz -= nz * imp * sign;
          c.vx *= 0.9; c.vz *= 0.9; c.r *= 0.5;
          c.r += -sign * vn * 0.08;
          e.wallHits++;
          this.events.push({ type: 'impact', id: e.id, strength: Math.min(1, vn / 20) });
        }
        e.d = sign > 0 ? wl : -wr;
      }
      // track limits
      const out = Math.abs(e.d) > t.halfWidth + t.kerbWidth + 0.25;
      if (out && !e.offTrack && this.state === 'racing') {
        if (e.lapValid && e.crossings > 0) {
          e.lapValid = false;
          if (e.isPlayer) this.events.push({ type: 'invalid' });
        }
      }
      e.offTrack = out;
      this.updateTiming(e, L);
      // AI stuck recovery
      if (e.ai && e.ai.stuckTime > 3 && this.state === 'racing') {
        const p = pointAt(t, e.s, t.race[e.loc.i], {});
        c.reset(p.px, p.pz, p.heading); e.ai.stuckTime = 0;
      }
      // heading check for AI spun backwards
      if (e.ai && this.state === 'racing') {
        const fx = Math.sin(c.heading), fz = Math.cos(c.heading);
        const dot = fx * t.tx[e.loc.i] + fz * t.tz[e.loc.i];
        if (dot < -0.2 && c.speed < 6) e.ai.stuckTime += dt * 3;
      }
    }
    this.updateOrder();
  }

  updateTow() {
    const L = this.t.length;
    for (const e of this.entries) {
      let tow = 0;
      for (const o of this.entries) {
        if (o === e || o.car.speed < 25) continue;
        let ds = o.s - e.s; if (ds < -L / 2) ds += L; if (ds > L / 2) ds -= L;
        const lat = Math.abs(o.d - e.d);
        if (ds > 4 && ds < 40 && lat < 2.5) tow = Math.max(tow, Math.min(1, (40 - ds) / 25) * Math.min(1, (2.5 - lat) / 1.2));
      }
      e.car.tow = tow;
    }
  }

  inDrsZone(s) {
    const f = s / this.t.length;
    for (let z = 0; z < DRS_ZONES.length; z++) {
      const Z = DRS_ZONES[z];
      if (Z.from < Z.to ? (f >= Z.from && f <= Z.to) : (f >= Z.from || f <= Z.to)) return z;
    }
    return -1;
  }

  updateTiming(e, L) {
    const prev = e.lastS, s = e.s;
    const crossedFwd = prev > L * 0.8 && s < L * 0.2;
    const crossedBack = prev < L * 0.2 && s > L * 0.8;
    if (crossedBack) e.crossings--;
    if (crossedFwd && this.state !== 'grid' && this.state !== 'lights') {
      e.crossings++;
      const now = this.raceTime;
      if (e.crossings >= 2 && e.sectorIdx >= 2) {
        const lap = now - e.lapStart;
        e.curSectors.push(now - e.sectorStart);
        const valid = e.lapValid;
        e.lastLap = { time: lap, valid, sectors: e.curSectors.slice() };
        e.lapTimes.push(e.lastLap);
        const pb = valid && lap < e.bestLap;
        if (pb) e.bestLap = lap;
        this.events.push({ type: 'lap', id: e.id, time: lap, valid, pb, lapNo: e.crossings - 1 });
      }
      e.lapStart = now; e.sectorStart = now; e.sectorIdx = 0; e.curSectors = []; e.lapValid = true;
      if (this.mode === 'race' && e.crossings > this.laps && !e.finished) {
        e.finished = true; e.finishTime = now; this.finishOrder.push(e);
        this.events.push({ type: 'finish', id: e.id, pos: this.finishOrder.length });
        if (e.isPlayer || this.finishOrder.length === 1) this.events.push({ type: 'chequered' });
      }
    }
    // sectors
    if (e.crossings >= 1 && e.sectorIdx < 2) {
      const f = this.t.sectors[e.sectorIdx] * L;
      if (prev < f && s >= f && s - prev < 50) {
        const st = this.raceTime - e.sectorStart;
        e.curSectors.push(st); e.sectorStart = this.raceTime; e.sectorIdx++;
        if (e.isPlayer) this.events.push({ type: 'sector', n: e.sectorIdx, time: st });
      }
    }
    // DRS detection
    if (this.mode === 'race') {
      for (let z = 0; z < DRS_ZONES.length; z++) {
        const det = DRS_ZONES[z].detect * L;
        if (prev < det && s >= det && s - prev < 50) e.drsAvail = e.crossings >= 2 && e.gapAhead > 0 && e.gapAhead < 1.0;
      }
      if (this.inDrsZone(s) < 0 && this.inDrsZone(prev) >= 0) e.drsAvail = false;
    } else {
      e.drsAvail = this.inDrsZone(s) >= 0;
    }
    e.lastS = s;
    e.progress = e.crossings >= 1 ? (e.crossings - 1) * L + s : s - L;
  }

  updateOrder() {
    const fin = this.finishOrder;
    const rest = this.entries.filter(e => !e.finished).sort((a, b) => b.progress - a.progress);
    const order = fin.concat(rest);
    order.forEach((e, i) => {
      e.position = i + 1;
      if (i > 0) {
        const ahead = order[i - 1];
        const spd = Math.max(20, e.car.speed);
        e.gapAhead = (ahead.progress - e.progress) / spd;
      } else e.gapAhead = 0;
    });
    this.order = order;
    if (this.mode === 'race' && this.state === 'racing' && this.player.finished && this.finishOrder.length >= 1) {
      // finish when player done and everyone else had time to cross (or 25s)
      if (rest.length === 0 || this.raceTime - this.player.finishTime > 25) this.state = 'finished';
    }
  }

  collideCars() {
    const E = this.entries, R = 0.95, off = 1.55;
    for (let i = 0; i < E.length; i++) for (let j = i + 1; j < E.length; j++) {
      const a = E[i].car, b = E[j].car;
      const dx0 = b.x - a.x, dz0 = b.z - a.z;
      if (dx0 * dx0 + dz0 * dz0 > 36) continue;
      for (const oa of [-off, off]) for (const ob of [-off, off]) {
        const ax = a.x + Math.sin(a.heading) * oa, az = a.z + Math.cos(a.heading) * oa;
        const bx = b.x + Math.sin(b.heading) * ob, bz = b.z + Math.cos(b.heading) * ob;
        const dx = bx - ax, dz = bz - az, d = Math.hypot(dx, dz);
        if (d < 2 * R && d > 1e-4) {
          const nx = dx / d, nz = dz / d, pen = 2 * R - d;
          a.x -= nx * pen / 2; a.z -= nz * pen / 2; b.x += nx * pen / 2; b.z += nz * pen / 2;
          const rv = (b.vx - a.vx) * nx + (b.vz - a.vz) * nz;
          if (rv < 0) {
            const j2 = -rv * 0.6;
            a.vx -= nx * j2; a.vz -= nz * j2; b.vx += nx * j2; b.vz += nz * j2;
            a.r += (oa > 0 ? 1 : -1) * j2 * 0.02 * Math.sign(nx * Math.cos(a.heading) - nz * Math.sin(a.heading));
            b.r -= (ob > 0 ? 1 : -1) * j2 * 0.02 * Math.sign(nx * Math.cos(b.heading) - nz * Math.sin(b.heading));
            this.events.push({ type: 'contact', a: E[i].id, b: E[j].id, strength: Math.min(1, -rv / 10) });
          }
        }
      }
    }
  }
}

function mulberry(a) {
  return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
