// Unified input: touch (drag-steer / tilt / buttons), keyboard, gamepad.
// Produces raw steer (-1..1, + = left), throttle, brake (0..1) and edge-triggered actions.

export class Input {
  constructor() {
    this.mode = 'drag';               // 'drag' | 'tilt' | 'buttons'
    this.raw = { steer: 0, throttle: 0, brake: 0, digital: false };
    this.actions = new Set();         // one-shot: 'drs','ers','cam','pause','up','down','restart'
    this.keys = new Set();
    this.drag = null;
    this.tilt = 0; this.tiltZero = 0; this.tiltOk = false;
    this.btn = { throttle: false, brake: false, left: false, right: false };
    this.sens = 1.0;
    this.pad = {};
    this.bindKeyboard();
  }

  bindKeyboard() {
    addEventListener('keydown', e => {
      if (e.repeat) return;
      this.keys.add(e.code);
      const map = { KeyC: 'cam', KeyD: 'drs', KeyE: 'ers', Escape: 'pause', KeyP: 'pause', ShiftLeft: 'up', ControlLeft: 'down', KeyQ: 'down', KeyR: 'restart' };
      if (map[e.code]) this.actions.add(map[e.code]);
    });
    addEventListener('keyup', e => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
  }

  rangePx() { return Math.max(60, Math.min(110, innerWidth * 0.09)) / this.sens; }

  bindTouch(root) {
    this.touchRoot = root;
    const zone = root.querySelector('#steerZone'), knob = root.querySelector('#steerKnob');
    const hint = root.querySelector('#steerHint');
    zone.addEventListener('pointerdown', e => {
      e.preventDefault();
      zone.setPointerCapture(e.pointerId);
      this.drag = { id: e.pointerId, x0: e.clientX, x: e.clientX };
      knob.style.display = 'block'; knob.style.left = e.clientX + 'px'; knob.style.top = e.clientY + 'px';
      knob.style.setProperty('--kx', '0px');
      hint.style.display = 'none';
    });
    zone.addEventListener('pointermove', e => {
      if (!this.drag || e.pointerId !== this.drag.id) return;
      this.drag.x = e.clientX;
      const r = this.rangePx();
      let dx = e.clientX - this.drag.x0;
      // floating origin: dragging past full lock moves the origin along (no dead stop when reversing)
      if (Math.abs(dx) > r) { this.drag.x0 = e.clientX - Math.sign(dx) * r; dx = Math.sign(dx) * r; knob.style.left = this.drag.x0 + 'px'; }
      knob.style.setProperty('--kx', dx * 0.45 + 'px');
    });
    const end = e => { if (this.drag && e.pointerId === this.drag.id) { this.drag = null; knob.style.display = 'none'; } };
    zone.addEventListener('pointerup', end); zone.addEventListener('pointercancel', end);

    const hold = (id, key) => {
      const el = root.querySelector(id);
      const on = e => { e.preventDefault(); el.setPointerCapture?.(e.pointerId); this.btn[key] = true; el.classList.add('down'); };
      const off = () => { this.btn[key] = false; el.classList.remove('down'); };
      el.addEventListener('pointerdown', on); el.addEventListener('pointerup', off);
      el.addEventListener('pointercancel', off); el.addEventListener('lostpointercapture', off);
    };
    hold('#btnThrottle', 'throttle'); hold('#btnBrake', 'brake'); hold('#btnLeft', 'left'); hold('#btnRight', 'right');
    const tap = (id, action) => root.querySelector(id).addEventListener('pointerdown', e => { e.preventDefault(); this.actions.add(action); });
    tap('#btnDrs', 'drs'); tap('#btnErs', 'ers'); tap('#btnUp', 'up'); tap('#btnDown', 'down');
  }

  // iOS requires a permission prompt from a user gesture: call this from a tap/click handler.
  // Steering angle = roll of the phone in the screen plane (like turning a wheel), taken from the
  // gravity vector, so it works whatever the recline angle and is immune to Euler-angle gimbal flips.
  async enableTilt() {
    const ask = async E => {
      if (E && typeof E.requestPermission === 'function') {
        try { return (await E.requestPermission()) === 'granted'; } catch { return false; }
      }
      return !!E;
    };
    const [motion, orient] = await Promise.all([ask(window.DeviceMotionEvent), ask(window.DeviceOrientationEvent)]);
    if (!motion && !orient) return false;
    if (!this.tiltBound) {
      this.tiltBound = true;
      const screenAngle = () => {
        const a = screen.orientation?.angle ?? window.orientation ?? 90;
        return ((a % 360) + 360) % 360;
      };
      // device (x right, y up, portrait) -> screen (X right, Y up) for the current rotation
      const toScreen = (x, y) => {
        switch (screenAngle()) {
          case 90: return [-y, x];
          case 180: return [-x, -y];
          case 270: return [y, -x];
          default: return [x, y];
        }
      };
      // atan(X/Y) is unchanged if a browser reports the vector with the opposite sign
      const roll = (X, Y) => Math.abs(Y) < 0.5 ? (X > 0 ? 80 : -80) : Math.atan(X / Y) * 180 / Math.PI;
      addEventListener('devicemotion', e => {
        const g = e.accelerationIncludingGravity;
        if (!g || g.x == null) return;
        const [X, Y] = toScreen(g.x, g.y);
        if (Math.hypot(X, Y) < 2) return;            // phone lying flat: no usable roll
        this.tilt = roll(X, Y); this.motionSeen = true; this.sensorReady();
      });
      // fallback for browsers without devicemotion: same roll from orientation angles
      addEventListener('deviceorientation', e => {
        if (this.motionSeen || e.beta == null || e.gamma == null) return;
        const b = e.beta * Math.PI / 180, c = e.gamma * Math.PI / 180;
        // up-vector in device coords from beta/gamma (alpha does not affect it)
        const x = -Math.cos(b) * Math.sin(c), y = Math.sin(b);
        const [X, Y] = toScreen(x, y);
        if (Math.hypot(X, Y) < 0.2) return;
        this.tilt = roll(X, Y); this.sensorReady();
      });
    }
    return true;
  }
  sensorReady() {
    if (this.tiltOk) return;
    this.tiltOk = true;
    this.setMode(this.mode);
  }
  calibrateTilt() { this.tiltZero = this.tilt; }

  setMode(mode) {
    this.mode = mode;
    if (this.touchRoot) {
      this.touchRoot.classList.toggle('buttons', mode === 'buttons');
      this.touchRoot.classList.toggle('tilt', mode === 'tilt' && this.tiltOk);
    }
  }

  consume(a) { if (this.actions.has(a)) { this.actions.delete(a); return true; } return false; }

  poll() {
    const k = this.keys;
    let steer = 0, throttle = 0, brake = 0, digital = false;
    if (k.has('ArrowLeft') || k.has('KeyA')) steer += 1;
    if (k.has('ArrowRight')) steer -= 1;
    if (steer) digital = true;
    if (k.has('ArrowUp') || k.has('KeyW')) throttle = 1;
    if (k.has('ArrowDown') || k.has('KeyS') || k.has('Space')) brake = 1;
    if ((this.mode === 'drag' || (this.mode === 'tilt' && !this.tiltOk)) && this.drag) {
      steer = -(this.drag.x - this.drag.x0) / this.rangePx(); digital = false;
    } else if (this.mode === 'tilt' && this.tiltOk) {
      steer = Math.max(-1, Math.min(1, (this.tilt - this.tiltZero) / (28 / this.sens))); digital = false;
    } else if (this.mode === 'buttons' && (this.btn.left || this.btn.right)) {
      steer = (this.btn.left ? 1 : 0) - (this.btn.right ? 1 : 0); digital = true;
    }
    if (this.btn.throttle) throttle = 1;
    if (this.btn.brake) brake = 1;
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) {
      if (!p) continue;
      const ax = p.axes[0] || 0;
      if (Math.abs(ax) > 0.06) { steer = -Math.sign(ax) * Math.pow((Math.abs(ax) - 0.06) / 0.94, 1.4); digital = false; }
      const rt = p.buttons[7]?.value || 0, lt = p.buttons[6]?.value || 0;
      if (rt > 0.02) throttle = rt;
      if (lt > 0.02) brake = lt;
      const edge = (i, a) => { const b = !!p.buttons[i]?.pressed; if (b && !this.pad[i]) this.actions.add(a); this.pad[i] = b; };
      edge(0, 'drs'); edge(1, 'ers'); edge(3, 'cam'); edge(9, 'pause'); edge(5, 'up'); edge(4, 'down');
    }
    this.raw.steer = Math.max(-1, Math.min(1, steer));
    this.raw.throttle = throttle; this.raw.brake = brake; this.raw.digital = digital;
    return this.raw;
  }
}

// Converts raw input into car controls: speed-sensitive steering, smoothing and optional assists.
export class DriverControl {
  constructor() { this.steer = 0; this.throttle = 0; this.brake = 0; this.revTimer = 0; }
  reset() { this.steer = 0; this.throttle = 0; this.brake = 0; this.revTimer = 0; }
  apply(car, raw, dt, assists) {
    const v = Math.max(0, car.u);
    // full input maps to less wheel angle at speed: keeps thumb steering precise at 300 km/h
    const lockScale = assists.steering ? 1 / (1 + Math.pow(v / 28, 1.6)) : 1 / (1 + Math.pow(v / 45, 1.5));
    const target = raw.steer * Math.max(0.12, lockScale);
    const rate = raw.digital ? 2.6 : 9;
    this.steer += Math.max(-rate * dt, Math.min(rate * dt, target - this.steer));
    let out = this.steer;
    if (assists.steering && v > 8) {
      // stability assist: automatic counter-steer proportional to body slip
      // wheels follow the direction of travel when the rear steps out (beta < 0 = sliding right)
      const beta = Math.atan2(car.v, Math.max(car.u, 1));
      const excess = Math.sign(beta) * Math.max(0, Math.abs(beta) - 0.03);
      out += excess * 0.9 / car.spec.maxSteer;
    }
    car.steer = Math.max(-1, Math.min(1, out));
    const tr = raw.throttle > this.throttle ? 4.5 : 9;
    this.throttle += Math.max(-tr * dt, Math.min(tr * dt, raw.throttle - this.throttle));
    const br = raw.brake > this.brake ? 8 : 10;
    this.brake += Math.max(-br * dt, Math.min(br * dt, raw.brake - this.brake));
    car.throttle = this.throttle; car.brake = this.brake;
    // hold brake at standstill to engage reverse; throttle to return to drive
    if (car.speed < 0.5 && raw.brake > 0.5 && raw.throttle < 0.1) { this.revTimer += dt; if (this.revTimer > 0.7) car.reverse = true; }
    else if (car.reverse && raw.throttle > 0.1 && car.speed < 0.5) { car.reverse = false; this.revTimer = 0; }
    if (car.reverse) { car.throttle = this.brake; car.brake = this.throttle; }
  }
}
