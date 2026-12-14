// Open-wheel car dynamics: planar bicycle model with
// - Pacejka-style lateral tyre curves
// - friction circle per axle (combined slip: power-oversteer, brake lock-up understeer)
// - longitudinal load transfer (front loads under braking, rear under throttle)
// - speed-squared downforce and drag
// - 8-speed gearbox, torque curve, traction control & ABS assists
// Pure JS (no rendering deps) so it can run headless for AI/physics tests.

export const CAR_SPEC = {
  mass: 878,             // car + driver + fuel (kg)
  Iz: 1150,              // yaw inertia (kg m^2)
  a: 1.95,               // CG -> front axle (m)
  b: 1.65,               // CG -> rear axle (m)
  cgH: 0.30,
  trackW: 1.6,
  wheelR: 0.36,
  mu: 1.75,              // peak tyre friction (warm slicks)
  B: 11.5, C: 1.85,      // Pacejka shape (front)
  rearGrip: 1.12,        // wider rear tyres: more grip
  rearB: 13.5,           // and stiffer rear cornering response (stability)
  slideMu: 0.88,         // sliding friction factor once saturated
  clA: 4.6,              // downforce coeff * area
  cdA: 1.05,             // drag coeff * area
  aeroBalance: 0.42,     // fraction of downforce on front axle
  rho: 1.225,
  maxSteer: 0.34,        // rad at the wheels
  brakeForce: 42000,     // total max brake force demand (N)
  brakeBias: 0.6,       // front share
  gears: [6.04, 5.03, 4.18, 3.48, 2.90, 2.41, 2.01, 1.67],
  finalDrive: 3.0,
  drivelineEff: 0.92,
  idleRpm: 4000, maxRpm: 12500, shiftUpRpm: 12050, shiftDownRpm: 8600,
  rollingRes: 160,
  ersPower: 120000,      // extra W when ERS deploying
};

export function torqueAt(rpm) {
  const x = rpm / 1000;
  if (x < 4) return 420;
  if (x < 10.5) return 420 + (x - 4) / 6.5 * 240;
  if (x < 12.5) return 660 - (x - 10.5) / 2 * 110;
  return 550 * Math.max(0, 1 - (x - 12.5) * 2);
}

export class Car {
  constructor(spec = CAR_SPEC) {
    this.spec = spec;
    this.reset(0, 0, 0);
    // inputs: throttle/brake 0..1, steer -1..1 (+ = left)
    this.throttle = 0; this.brake = 0; this.steer = 0;
    this.tc = true; this.abs = true; this.autoGear = true;
    this.ersOn = false; this.ersEnergy = 1;
    this.drsOpen = false;
    this.surfaceMu = 1; this.surfaceDrag = 0;
    this.tow = 0;              // 0..1 slipstream strength, set by the World
  }

  reset(x, z, heading) {
    this.x = x; this.z = z; this.heading = heading;
    this.vx = 0; this.vz = 0; this.r = 0;
    this.u = 0; this.v = 0;
    this.gear = 1; this.rpm = 4000;
    this.shiftTimer = 0;
    this.ax = 0; this.ay = 0;
    this.steerAngle = 0;
    this.slipF = 0; this.slipR = 0;
    this.wheelspin = 0; this.lockup = 0;
    this.FzF = 0; this.FzR = 0;
    this.wheelRot = 0;
    this.reverse = false;
  }

  get speed() { return Math.hypot(this.vx, this.vz); }

  shift(dir) {
    const g = this.gear + dir;
    if (g < 1 || g > this.spec.gears.length || this.shiftTimer > 0) return;
    this.gear = g; this.shiftTimer = 0.05;
  }

  step(dt) {
    const S = this.spec;
    const m = S.mass, L = S.a + S.b, g = 9.81;
    const sh = Math.sin(this.heading), ch = Math.cos(this.heading);
    let u = this.vx * sh + this.vz * ch;   // forward
    let v = this.vx * ch - this.vz * sh;   // left
    const r = this.r;
    const spd = Math.hypot(u, v);

    const delta = this.steer * S.maxSteer;
    this.steerAngle = delta;

    // aero
    const q = 0.5 * S.rho * u * u;
    // following closely: less drag on the straights, less downforce in corners (dirty air)
    const down = q * S.clA * (this.drsOpen ? 0.86 : 1) * (1 - 0.1 * this.tow);
    const drag = q * S.cdA * (this.drsOpen ? 0.78 : 1) * (1 - 0.3 * this.tow) * Math.sign(u);

    // vertical loads with longitudinal transfer
    const dFz = m * this.ax * S.cgH / L;
    const FzF = Math.max(200, m * g * S.b / L + down * S.aeroBalance - dFz);
    const FzR = Math.max(200, m * g * S.a / L + down * (1 - S.aeroBalance) + dFz);
    this.FzF = FzF; this.FzR = FzR;

    const mu = S.mu * this.surfaceMu;
    const muF = mu * (1 - 0.045 * (FzF / 6000 - 1));   // load sensitivity
    const muR = mu * (1 - 0.045 * (FzR / 6000 - 1));
    const maxF = muF * FzF, maxR = muR * FzR * S.rearGrip;

    // slip angles first (needed by traction control)
    const uAbs = Math.max(Math.abs(u), 4);
    const alphaF = Math.atan2(v + S.a * r, uAbs) - delta * (u < 0 ? -1 : 1);
    const alphaR = Math.atan2(v - S.b * r, uAbs);
    const pacF = Math.sin(S.C * Math.atan(S.B * alphaF));
    const pacR = Math.sin(S.C * Math.atan(S.rearB * alphaR));

    // ---------- longitudinal ----------
    const gr = S.gears[this.gear - 1] * S.finalDrive;
    const wheelRpm = Math.abs(u) / S.wheelR * 60 / (2 * Math.PI);
    const rpm = Math.max(S.idleRpm, wheelRpm * gr);
    if (this.shiftTimer > 0) this.shiftTimer -= dt;

    const throttle = this.throttle;
    let driveF = 0;
    if (this.reverse) {
      driveF = -throttle * 4500;
    } else if (this.shiftTimer <= 0) {
      driveF = torqueAt(rpm) * throttle * gr * S.drivelineEff / S.wheelR;
      if (this.ersOn && this.ersEnergy > 0 && throttle > 0.5) {
        driveF += S.ersPower / Math.max(spd, 8) * throttle;
        this.ersEnergy = Math.max(0, this.ersEnergy - dt / 22);
      }
      if (rpm >= S.maxRpm) driveF *= 0.15;
    }
    let wheelspin = 0;
    if (driveF > 0) {
      const cap = maxR * 0.97;
      if (this.tc) {
        // leave enough of the friction circle for the cornering force the rear needs
        const latNeed = Math.min(0.95, Math.abs(pacR) * 1.08) * maxR;
        const tcCap = Math.max(0.18 * maxR, Math.sqrt(Math.max(0, maxR * maxR - latNeed * latNeed)) * 0.94);
        if (driveF > tcCap) { driveF = tcCap; this.tcActive = 1; } else this.tcActive = 0;
      } else if (driveF > cap) { wheelspin = Math.min(1, (driveF - cap) / cap); driveF = cap * S.slideMu; }
    }
    const brakeF = this.brake * S.brakeForce;
    let bF = brakeF * S.brakeBias, bR = brakeF * (1 - S.brakeBias);
    let lockF = 0, lockR = 0;
    if (this.abs) {
      // ABS + stability: keep wheels rolling and preserve cornering capacity
      const latF = Math.min(0.92, Math.abs(pacF) * 1.05) * maxF;
      const latR = Math.min(0.92, Math.abs(pacR) * 1.1) * maxR;
      const capBF = Math.max(0.3 * maxF, Math.sqrt(Math.max(0, maxF * maxF - latF * latF)) * 0.96);
      const capBR = Math.max(0.25 * maxR, Math.sqrt(Math.max(0, maxR * maxR - latR * latR)) * 0.94);
      this.absActive = (bF > capBF || bR > capBR) ? 1 : 0;
      bF = Math.min(bF, capBF); bR = Math.min(bR, capBR);
    } else {
      if (bF > maxF) { lockF = Math.min(1, (bF - maxF) / maxF + 0.3); bF = maxF * S.slideMu; }
      if (bR > maxR) { lockR = Math.min(1, (bR - maxR) / maxR + 0.3); bR = maxR * S.slideMu; }
    }
    const dirU = Math.abs(u) > 0.3 ? Math.sign(u) : 0;
    const FxF = -bF * dirU;
    let FxR = driveF - bR * dirU;
    if (Math.abs(FxR) > maxR) FxR = Math.sign(FxR) * maxR;

    // ---------- lateral ----------
    const capF = Math.sqrt(Math.max(0, maxF * maxF - FxF * FxF)) * (1 - 0.75 * lockF);
    const capR = Math.sqrt(Math.max(0, maxR * maxR - FxR * FxR)) * (1 - 0.6 * wheelspin);
    let FyF = -pacF * capF;
    let FyR = -pacR * capR;
    this.slipF = Math.abs(alphaF) / 0.095 + lockF * 2;
    this.slipR = Math.abs(alphaR) / 0.08 + wheelspin * 2 + lockR * 2;
    this.wheelspin = wheelspin; this.lockup = Math.max(lockF, lockR);
    if (spd < 3) { const k = spd / 3; FyF *= k; FyR *= k; }

    const cosd = Math.cos(delta), sind = Math.sin(delta);
    const roll = S.rollingRes * dirU + this.surfaceDrag * m * g * dirU * Math.min(1, Math.abs(u) / 5);
    const Fx = FxR + FxF * cosd - FyF * sind - drag - roll;
    const Fy = FyR + FyF * cosd + FxF * sind;
    const Mz = S.a * (FyF * cosd + FxF * sind) - S.b * FyR;

    const du = Fx / m + v * r;
    const dv = Fy / m - u * r;
    const dr = Mz / S.Iz;

    u += du * dt; v += dv * dt;
    let rNew = r + dr * dt;
    if (Math.abs(u) < 6) {             // low speed: blend to kinematic
      const rk = u * Math.tan(delta) / L;
      const w = 1 - Math.abs(u) / 6;
      rNew = rNew * (1 - w) + rk * w;
      v *= (1 - w * 0.5);
    }
    if (this.brake > 0.1 && Math.abs(u) < 0.5 && throttle < 0.05) { u = 0; v *= 0.9; rNew *= 0.9; }

    this.ax = this.ax * 0.8 + (Fx / m) * 0.2;
    this.ay = Fy / m;
    this.r = rNew;
    this.heading += rNew * dt;
    const sh2 = Math.sin(this.heading), ch2 = Math.cos(this.heading);
    this.vx = u * sh2 + v * ch2;
    this.vz = u * ch2 - v * sh2;
    this.x += this.vx * dt; this.z += this.vz * dt;
    this.u = u; this.v = v;

    // rpm & gearbox
    const wheelRpm2 = Math.abs(u) / S.wheelR * 60 / (2 * Math.PI);
    let targetRpm = Math.max(S.idleRpm, wheelRpm2 * S.gears[this.gear - 1] * S.finalDrive);
    if (wheelspin > 0) targetRpm = Math.min(S.maxRpm + 100, targetRpm + wheelspin * 3500);
    if (this.gear === 1 && Math.abs(u) < 8 && throttle > 0.2) targetRpm = Math.max(targetRpm, S.idleRpm + throttle * 6500 * (1 - Math.abs(u) / 8));
    this.rpm += (targetRpm - this.rpm) * Math.min(1, dt * 25);
    if (this.autoGear && !this.reverse && this.shiftTimer <= 0) {
      if (this.rpm > S.shiftUpRpm && this.gear < S.gears.length) this.shift(1);
      else if (this.gear > 1) {
        const lowerRpm = wheelRpm2 * S.gears[this.gear - 2] * S.finalDrive;
        if (lowerRpm < S.shiftDownRpm + (this.brake > 0.2 ? 2200 : 0) && lowerRpm < S.maxRpm - 300) this.shift(-1);
      }
    }
    this.wheelRot += u / S.wheelR * dt;
    if (this.brake > 0.2) this.ersEnergy = Math.min(1, this.ersEnergy + dt * this.brake / 30);
  }
}
