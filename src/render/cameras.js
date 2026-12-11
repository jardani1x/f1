// Camera rig: chase (spring-damped), far chase, T-cam, cockpit (with g-force head motion & kerb shake), nose.
import * as THREE from 'three';

export const CAM_MODES = ['chase', 'far', 'tcam', 'cockpit', 'nose'];

const tmpV = new THREE.Vector3(), tmpL = new THREE.Vector3();

export class CameraRig {
  constructor(camera) {
    this.cam = camera;
    this.mode = 'chase';
    this.heading = 0; this.pos = new THREE.Vector3(); this.look = new THREE.Vector3();
    this.shake = 0; this.t = 0; this.inited = false;
    this.headX = 0; this.headZ = 0;
    this.orbit = 0;
  }
  setMode(m) { this.mode = m; this.inited = false; }
  next() { this.setMode(CAM_MODES[(CAM_MODES.indexOf(this.mode) + 1) % CAM_MODES.length]); return this.mode; }
  get inCockpit() { return this.mode === 'cockpit' || this.mode === 'nose'; }

  // carObj: three Group of the player car (already placed); car: physics Car; surface: 0..3
  update(dt, carObj, car, surface, impact) {
    this.t += dt;
    const cam = this.cam;
    const h = carObj.rotation.y;
    const fx = Math.sin(h), fz = Math.cos(h);
    const spd = car.speed;
    if (!this.inited) { this.heading = h; this.pos.set(carObj.position.x - fx * 7, 2.2, carObj.position.z - fz * 7); this.inited = true; }
    // shake from kerbs / grass / impacts / speed
    const target = (surface === 1 ? 0.5 : surface >= 2 ? 0.9 : 0) * Math.min(1, spd / 30) + impact;
    this.shake += (target - this.shake) * Math.min(1, dt * 12);
    const sx = (Math.sin(this.t * 61) + Math.sin(this.t * 37.3)) * 0.5 * this.shake;
    const sy = (Math.sin(this.t * 53.1) + Math.sin(this.t * 71.7)) * 0.5 * this.shake;
    const hiSpeedBuzz = Math.min(1, spd / 90) * 0.004;
    let fov = 60;

    if (this.mode === 'chase' || this.mode === 'far') {
      const far = this.mode === 'far';
      // follow heading with lag; uses velocity direction when sliding so the camera shows drifts
      let dh = h - this.heading; while (dh > Math.PI) dh -= 2 * Math.PI; while (dh < -Math.PI) dh += 2 * Math.PI;
      this.heading += dh * Math.min(1, dt * (far ? 3.5 : 5.5));
      const hx = Math.sin(this.heading), hz = Math.cos(this.heading);
      const dist = (far ? 9.5 : 6.4) + spd * 0.012;
      const height = far ? 3.1 : 1.95;
      tmpV.set(carObj.position.x - hx * dist, height, carObj.position.z - hz * dist);
      this.pos.lerp(tmpV, Math.min(1, dt * 14));
      cam.position.copy(this.pos);
      cam.position.x += sx * 0.03; cam.position.y += sy * 0.03 + Math.sin(this.t * 90) * hiSpeedBuzz;
      tmpL.set(carObj.position.x + fx * 4, far ? 1.0 : 0.95, carObj.position.z + fz * 4);
      cam.lookAt(tmpL);
      fov = 60 + Math.min(14, spd * 0.13);
    } else {
      // onboard cameras: car-local offsets
      const local = this.mode === 'cockpit' ? [0, 0.755, 0.02] : this.mode === 'tcam' ? [0, 1.13, -0.62] : [0, 0.33, 2.45];
      // head motion against g-forces (cockpit only)
      const gx = this.mode === 'cockpit' ? -car.ay * 0.0016 : 0;
      const gz = this.mode === 'cockpit' ? car.ax * 0.0018 : 0;
      this.headX += (gx - this.headX) * Math.min(1, dt * 8);
      this.headZ += (gz - this.headZ) * Math.min(1, dt * 8);
      tmpV.set(local[0] + this.headX * (h ? 1 : 1), local[1], local[2] + this.headZ);
      carObj.localToWorld(tmpV);
      cam.position.copy(tmpV);
      cam.position.y += sy * 0.012 + Math.sin(this.t * 90) * hiSpeedBuzz * 0.6;
      cam.position.x += sx * 0.012;
      // look slightly into the corner
      const lookYaw = car.r * 0.12;
      const lx = Math.sin(h + lookYaw), lz = Math.cos(h + lookYaw);
      tmpL.set(cam.position.x + lx * 20, cam.position.y - (this.mode === 'nose' ? 0.4 : this.mode === 'cockpit' ? 0.45 : 0.9), cam.position.z + lz * 20);
      cam.lookAt(tmpL);
      cam.rotateZ(-car.ay * 0.0025 * (this.mode === 'cockpit' ? 1 : 0.3));
      fov = (this.mode === 'cockpit' ? 70 : 66) + Math.min(10, spd * 0.09);
    }
    if (Math.abs(cam.fov - fov) > 0.05) { cam.fov += (fov - cam.fov) * Math.min(1, dt * 3); cam.updateProjectionMatrix(); }
  }

  // slow orbit for menus / results
  orbitAround(dt, target, radius = 7.5, height = 1.6) {
    this.orbit += dt * 0.18;
    const cam = this.cam;
    cam.position.set(target.x + Math.sin(this.orbit) * radius, height, target.z + Math.cos(this.orbit) * radius);
    cam.lookAt(target.x, 0.55, target.z);
    if (cam.fov !== 45) { cam.fov = 45; cam.updateProjectionMatrix(); }
    this.inited = false;
  }
}
