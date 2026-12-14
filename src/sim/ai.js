// AI driver: follows the racing line with pure-pursuit steering and a
// physics-derived speed profile (corner speed from grip + downforce, braking zones by backward pass).
import { CAR_SPEC } from './car.js';
import { pointAt } from '../core/track.js';

export function buildSpeedProfile(t, spec = CAR_SPEC, gripFactor = 0.9) {
  const n = t.count, span = 4, g = 9.81;
  const px = new Float64Array(n), pz = new Float64Array(n);
  for (let i = 0; i < n; i++) { px[i] = t.x[i] + t.tz[i] * t.race[i]; pz[i] = t.z[i] - t.tx[i] * t.race[i]; }
  const kappa = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = (i - span + n) % n, c = (i + span) % n;
    const ax = px[a], az = pz[a], bx = px[i], bz = pz[i], cx = px[c], cz = pz[c];
    const ab = Math.hypot(bx - ax, bz - az), bc = Math.hypot(cx - bx, cz - bz), ca = Math.hypot(ax - cx, az - cz);
    const cross = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
    kappa[i] = Math.abs(2 * cross / (ab * bc * ca + 1e-9));
  }
  // smooth curvature (max-ish filter keeps apex speed conservative)
  const ks = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0, mx = 0;
    for (let k = -3; k <= 3; k++) { const v = kappa[(i + k + n) % n]; s += v; mx = Math.max(mx, v); }
    ks[i] = 0.5 * (s / 7) + 0.5 * mx;
  }
  const mu = spec.mu * gripFactor, m = spec.mass;
  const kd = 0.5 * spec.rho * spec.clA;
  const kdr = 0.5 * spec.rho * spec.cdA;
  const v = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const den = ks[i] - mu * kd / m;
    v[i] = den <= 1e-5 ? 95 : Math.min(95, Math.sqrt(mu * g / den));
  }
  // backward pass for braking (two loops to wrap)
  const ds = t.ds;
  for (let pass = 0; pass < 2; pass++) {
    for (let i = n - 1; i >= 0; i--) {
      const nx = v[(i + 1) % n];
      const aTot = mu * (g + kd * nx * nx / m);
      const aLat = nx * nx * ks[(i + 1) % n];
      const dec = 0.8 * Math.sqrt(Math.max(0, aTot * aTot - aLat * aLat)) + kdr * nx * nx / m;
      v[i] = Math.min(v[i], Math.sqrt(nx * nx + 2 * dec * ds));
    }
  }
  return { v, kappa: ks };
}

export class AIDriver {
  constructor(track, profile, skill = 0.95, seed = 1) {
    this.t = track; this.profile = profile; this.skill = skill;
    this.offset = 0;            // lateral offset from racing line (overtakes)
    this.targetOffset = 0;
    this.rng = mulberry(seed);
    this.aggression = this.rng();   // 0..1: how late this driver brakes
    this.form = 0;                  // small pace change, redrawn every lap
    this.lastS = null;
    this.attack = null;             // { id, side, time }
    this.cooldown = 0;
    this.defence = 0;               // side being covered (+1 left, -1 right), 0 = none
    this.defended = false;          // one defensive move per straight
    this.tmp = {};
    this.stuckTime = 0;
  }

  // next corner within `range` metres: inside side (+1 left, -1 right) and distance to it
  nextCorner(i, range = 160) {
    const t = this.t, n = t.count, steps = Math.floor(range / t.ds);
    for (let k = 0; k < steps; k++) {
      const j = (i + k) % n;
      if (this.profile.kappa[j] < 0.007) continue;
      const a = (j - 4 + n) % n, c = (j + 4) % n;
      const turn = t.tx[c] * t.tz[a] - t.tz[c] * t.tx[a];   // > 0 turns left
      return { side: turn > 0 ? 1 : -1, dist: k * t.ds };
    }
    return null;
  }

  // Decide where to sit across the road and how fast traffic allows us to go.
  racecraft(car, loc, dt, others, raceTime) {
    const t = this.t, spd = Math.max(car.u, 0);
    const edge = t.halfWidth - 1.2;
    // offsets are applied at the pursuit point, so measure them against the line there
    const line = t.race[(loc.i + Math.round((9 + spd * 0.38) / t.ds)) % t.count] || 0;
    const corner = this.nextCorner(loc.i);
    const inCorner = corner !== null && corner.dist < 8;
    if (inCorner) this.defended = false;
    this.cooldown = Math.max(0, this.cooldown - dt);

    let followCap = Infinity, ahead = null, behind = null, beside = null;
    for (const o of others) {
      let ds = o.s - loc.s; if (ds < -t.length / 2) ds += t.length; if (ds > t.length / 2) ds -= t.length;
      const lat = o.d - loc.d;
      if (Math.abs(ds) < 7 && Math.abs(lat) < 4 && (!beside || Math.abs(ds) < Math.abs(beside.ds))) beside = { o, ds };
      if (ds > 0 && ds < 10 + spd * 0.45 && Math.abs(lat) < 2.4) followCap = Math.min(followCap, Math.max(0, o.car.u) + (ds - 7.5) * 0.8);
      if (ds > 0 && ds < 32 && (!ahead || ds < ahead.ds)) ahead = { o, ds };
      if (ds < -5 && ds > -18 && (!behind || ds > behind.ds)) behind = { o, ds };
    }

    // --- attack ---
    const want = this.profile.v[loc.i] * this.skill;
    if (!this.attack && ahead && raceTime > 4 && this.cooldown === 0
        && (spd > ahead.o.car.u + 0.5 || want > ahead.o.car.u + 3 || ahead.ds < 12)) {
      let side = corner ? corner.side : (ahead.o.d > 0 ? -1 : 1);
      if (Math.abs(ahead.o.d + side * 3.1) > edge) side = -side;
      this.attack = { id: ahead.o.id, side, time: 0 };
      this.defence = 0;
    }
    let desired = null;
    if (this.attack) {
      const A = this.attack;
      A.time += dt;
      const o = others.find(e => e.id === A.id);
      let ds = o ? o.s - loc.s : -Infinity;
      if (ds < -t.length / 2) ds += t.length; if (ds > t.length / 2) ds -= t.length;
      if (!o || ds < -9 || ds > 45 || A.time > 9) {
        if (ds > -9) this.cooldown = 2 + this.rng() * 2;     // move failed: settle before retrying
        this.attack = null;
      } else {
        if (Math.abs(o.d + A.side * 3.1) > edge && Math.abs(ds) > 7) A.side = -A.side;
        desired = o.d + A.side * 3.1;
      }
    } else if (this.defence) {
      if (inCorner) this.defence = 0;
      else desired = this.defence * Math.min(edge, 2.6);
    } else if (!this.defended && behind && corner && corner.dist > 40 && corner.dist < 150
        && behind.o.car.u > spd + 1.5) {
      this.defence = corner.side;
      this.defended = true;
    }

    // --- never steer into a car that is alongside ---
    if (beside) {
      const away = loc.d >= beside.o.d ? 1 : -1;
      const keep = beside.o.d + away * 3.1;
      if (desired === null) desired = line + this.offset;
      desired = away > 0 ? Math.max(desired, keep) : Math.min(desired, keep);
      // overlapped but squeezed and behind: back out instead of rubbing
      if (beside.ds > 0.5 && Math.abs(beside.o.d - loc.d) < 2.6) followCap = Math.min(followCap, Math.max(0, beside.o.car.u) - 1.5);
    }

    if (desired === null) this.targetOffset *= 0.99;
    else this.targetOffset = Math.max(-7, Math.min(7, Math.max(-edge, Math.min(edge, desired)) - line));
    this.offset += (this.targetOffset - this.offset) * Math.min(1, dt * (beside ? 3.5 : 1.6));
    return { followCap, corner };
  }

  drive(car, loc, dt, others, raceTime = 0) {
    const t = this.t, n = t.count;
    const spd = Math.max(car.u, 0);
    if (this.lastS !== null && this.lastS - loc.s > t.length / 2) this.form = (this.rng() - 0.5) * 0.016;
    this.lastS = loc.s;
    const { followCap } = this.racecraft(car, loc, dt, others, raceTime);

    // pure pursuit on racing line (+offset)
    const Ld = 9 + spd * 0.38;
    const tgt = pointAt(t, loc.s + Ld, 0, this.tmp);
    const lat = Math.max(-t.halfWidth + 1.1, Math.min(t.halfWidth - 1.1, tgt.race + this.offset));
    const tx = tgt.x + tgt.nx * lat - car.x, tz = tgt.z + tgt.nz * lat - car.z;
    const sh = Math.sin(car.heading), ch = Math.cos(car.heading);
    const fwd = tx * sh + tz * ch, left = tx * ch - tz * sh;
    const dist2 = fwd * fwd + left * left;
    const curv = 2 * left / Math.max(dist2, 1);
    const L = car.spec.a + car.spec.b;
    let delta = Math.atan(curv * L * 1.05);
    // yaw-rate damping against oversteer snaps
    // counter-steer when yawing faster than the path needs (oversteer)
    const yawErr = car.r - spd * curv;
    delta -= 0.06 * yawErr;
    if (car.slipR > 1.25) delta -= 0.12 * Math.sign(car.r) * Math.min(1, car.slipR - 1.25);
    // cap steering to what the path needs (prevents over-rotation)
    const need = Math.abs(Math.atan(this.profile.kappa[loc.i] * L)) * 1.8 + 0.035;
    delta = Math.max(-need - 0.05, Math.min(need + 0.05, delta));
    car.steer = Math.max(-1, Math.min(1, delta / car.spec.maxSteer));

    // speed control
    // a shorter look-ahead means braking later
    const reach = 0.27 - 0.05 * this.aggression - (this.attack ? 0.025 : 0);
    const look = Math.floor((loc.s + spd * reach) / t.ds) % n;
    const limit = this.profile.v[(look + n) % n];
    // skill decides corner speed; flat out on the straights so a tow can be used
    let vt = limit >= 90 ? limit : limit * Math.min(1, this.skill + this.form);
    if (Math.abs(this.offset) > 1.5 && this.profile.kappa[loc.i] > 0.004) vt *= 0.975;
    car.ersOn = !!this.attack && this.profile.kappa[loc.i] < 0.004;
    vt = Math.min(vt, Math.max(followCap, 5));
    const err = vt - spd;
    if (err > 0) { car.throttle = Math.min(1, 0.25 + err * 0.35); car.brake = 0; }
    else { car.throttle = Math.max(0, 0.25 + err * 0.6); car.brake = Math.min(1, -err * 0.22); if (car.brake < 0.05) car.brake = 0; }
    // ease off brakes and throttle when the rear is sliding
    if (car.slipR > 1.3) { car.brake *= 0.5; car.throttle *= 0.5; }

    // recovery if facing wrong way / stuck
    if (spd < 2) this.stuckTime += dt; else this.stuckTime = 0;
  }
}

function mulberry(a) {
  return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
