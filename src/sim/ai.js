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
    this.wobble = 0;
    this.tmp = {};
    this.stuckTime = 0;
  }

  drive(car, loc, dt, others) {
    const t = this.t, n = t.count;
    const spd = Math.max(car.u, 0);
    // traffic: look for car ahead within 30 m on similar lateral position
    this.targetOffset *= 0.995;
    let followCap = Infinity;
    for (const o of others) {
      let ds = o.s - loc.s; if (ds < -t.length / 2) ds += t.length; if (ds > t.length / 2) ds -= t.length;
      if (ds > -6 && ds < 7 && Math.abs(o.d - loc.d) < 3.2) {
        // alongside: hold our side of the road
        const push = o.d > loc.d ? -1 : 1;
        this.targetOffset = Math.max(-5, Math.min(5, this.targetOffset + push * dt * 3));
      }
      if (ds > 0 && ds < 10 + spd * 0.45 && Math.abs(o.d - loc.d) < 2.3) {
        const os = Math.max(0, o.car.u);
        followCap = Math.min(followCap, os + (ds - 9) * 0.6);
      }
      if (ds > 0 && ds < 28) {
        const myLat = loc.d, theirLat = o.d;
        if (Math.abs(myLat - theirLat) < 2.6) {
          const roomL = t.halfWidth - 1.3 - theirLat, roomR = theirLat + t.halfWidth - 1.3;
          const side = roomL > roomR ? 1 : -1;
          const desired = theirLat + side * 2.7 - (t.race[loc.i] || 0);
          this.targetOffset = Math.max(-5, Math.min(5, desired));
        }
      }
    }
    this.offset += (this.targetOffset - this.offset) * Math.min(1, dt * 1.2);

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
    const look = Math.floor((loc.s + spd * 0.25) / t.ds) % n;
    let vt = this.profile.v[(look + n) % n] * this.skill;
    if (Math.abs(this.offset) > 1.5) vt *= 0.985;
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
