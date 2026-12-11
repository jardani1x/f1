// Shared track math: used by the build tool (Node), the Blender pipeline (via JSON) and the game.
// World convention (three.js): y up, plan (x, y) -> world (x, -y).
// Heading theta: forward = (sin t, cos t) in (x, z). Left normal = (fz, -fx). Positive curvature = left turn.

const DS = 2; // sample spacing (m)

function catmullRomCentripetal(p0, p1, p2, p3, t) {
  const alpha = 0.5;
  const d = (a, b) => Math.pow(Math.hypot(b[0] - a[0], b[1] - a[1]), alpha) || 1e-4;
  const t0 = 0, t1 = t0 + d(p0, p1), t2 = t1 + d(p1, p2), t3 = t2 + d(p2, p3);
  const tt = t1 + (t2 - t1) * t;
  const lerp = (a, b, ta, tb) => {
    const w = (tt - ta) / (tb - ta);
    return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w];
  };
  const A1 = lerp(p0, p1, t0, t1), A2 = lerp(p1, p2, t1, t2), A3 = lerp(p2, p3, t2, t3);
  const B1 = lerp(A1, A2, t0, t2), B2 = lerp(A2, A3, t1, t3);
  return lerp(B1, B2, t1, t2);
}

function smoothArray(arr, radius, passes = 1) {
  const n = arr.length;
  let a = Float64Array.from(arr);
  for (let p = 0; p < passes; p++) {
    const b = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let k = -radius; k <= radius; k++) s += a[(i + k + n) % n];
      b[i] = s / (2 * radius + 1);
    }
    a = b;
  }
  return a;
}

export function buildTrackData(circuit, startPlan = [350, 0]) {
  const pts = circuit.points;
  const n = pts.length;
  const dense = [];
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n];
    const steps = Math.max(8, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 0.5));
    for (let s = 0; s < steps; s++) dense.push(catmullRomCentripetal(p0, p1, p2, p3, s / steps));
  }
  const cum = [0];
  for (let i = 1; i <= dense.length; i++) {
    const a = dense[i - 1], b = dense[i % dense.length];
    cum.push(cum[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const total = cum[cum.length - 1];
  let best = 0, bd = Infinity;
  dense.forEach((p, i) => { const d = Math.hypot(p[0] - startPlan[0], p[1] - startPlan[1]); if (d < bd) { bd = d; best = i; } });
  const s0 = cum[best];
  const count = Math.round(total / DS);
  const ds = total / count;
  const X = new Float64Array(count), Z = new Float64Array(count);
  let j = 0;
  for (let i = 0; i < count; i++) {
    const s = (s0 + i * ds) % total;
    while (!(cum[j] <= s && s < cum[j + 1])) j = (j + 1) % (cum.length - 1);
    const a = dense[j], b = dense[(j + 1) % dense.length];
    const w = (s - cum[j]) / (cum[j + 1] - cum[j]);
    X[i] = a[0] + (b[0] - a[0]) * w;
    Z[i] = -(a[1] + (b[1] - a[1]) * w);
  }
  const TX = new Float64Array(count), TZ = new Float64Array(count), H = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const a = (i - 1 + count) % count, b = (i + 1) % count;
    const dx = X[b] - X[a], dz = Z[b] - Z[a], l = Math.hypot(dx, dz);
    TX[i] = dx / l; TZ[i] = dz / l; H[i] = Math.atan2(TX[i], TZ[i]);
  }
  const rawK = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    let dh = H[(i + 1) % count] - H[(i - 1 + count) % count];
    while (dh > Math.PI) dh -= 2 * Math.PI;
    while (dh < -Math.PI) dh += 2 * Math.PI;
    rawK[i] = dh / (2 * ds);
  }
  const K = smoothArray(rawK, 3, 2);

  const halfW = circuit.width / 2;
  const kerbL = new Uint8Array(count), kerbR = new Uint8Array(count);
  const wallLraw = new Float64Array(count).fill(halfW + circuit.wallOffset);
  const wallRraw = new Float64Array(count).fill(halfW + circuit.wallOffset);
  const runoffL = new Uint8Array(count), runoffR = new Uint8Array(count);
  const dil = 12, dilW = 45;
  for (let i = 0; i < count; i++) {
    const k = Math.abs(K[i]);
    if (k > 1 / 320) for (let d = -dil; d <= dil; d++) { const q = (i + d + count) % count; kerbL[q] = 1; kerbR[q] = 1; }
    if (k > 1 / 180) {
      for (let d = -dilW; d <= dilW + 15; d++) {
        const q = (i + d + count) % count;
        if (K[i] > 0) { wallRraw[q] = halfW + circuit.wallOffsetCorner; runoffR[q] = 1; }
        else { wallLraw[q] = halfW + circuit.wallOffsetCorner; runoffL[q] = 1; }
      }
    }
  }
  const wallL = smoothArray(wallLraw, 10, 2), wallR = smoothArray(wallRraw, 10, 2);

  const data = {
    name: circuit.name, shortName: circuit.shortName,
    ds, length: total, count, halfWidth: halfW, kerbWidth: circuit.kerbWidth,
    sectors: circuit.sectors,
    x: Array.from(X, r3), z: Array.from(Z, r3), tx: Array.from(TX, r5), tz: Array.from(TZ, r5),
    k: Array.from(K, r6),
    kerbL: Array.from(kerbL), kerbR: Array.from(kerbR),
    runoffL: Array.from(runoffL), runoffR: Array.from(runoffR),
    wallL: Array.from(wallL, r3), wallR: Array.from(wallR, r3),
  };
  data.race = Array.from(computeRacingLine(data), r3);
  data.grid = [];
  for (let i = 0; i < 12; i++) {
    data.grid.push({ s: r3(total - (12 + i * 8.5)), d: i % 2 === 0 ? 2.8 : -2.8 });
  }
  return data;
}

const r3 = v => Math.round(v * 1000) / 1000;
const r5 = v => Math.round(v * 1e5) / 1e5;
const r6 = v => Math.round(v * 1e6) / 1e6;

// Minimum-curvature-ish racing line via constrained smoothing of lateral offsets.
function computeRacingLine(t) {
  const n = t.count, step = 5;
  const m = Math.floor(n / step);
  const cx = [], cz = [], nx = [], nz = [], lim = [];
  for (let i = 0; i < m; i++) {
    const q = i * step;
    cx.push(t.x[q]); cz.push(t.z[q]); nx.push(t.tz[q]); nz.push(-t.tx[q]);
    lim.push(t.halfWidth - 1.15);
  }
  const d = new Float64Array(m);
  const px = new Float64Array(m), pz = new Float64Array(m);
  for (let it = 0; it < 6000; it++) {
    for (let i = 0; i < m; i++) { px[i] = cx[i] + nx[i] * d[i]; pz[i] = cz[i] + nz[i] * d[i]; }
    for (let i = 0; i < m; i++) {
      const a = (i - 2 + m) % m, b = (i - 1 + m) % m, c = (i + 1) % m, e = (i + 2) % m;
      const gx = px[a] - 4 * px[b] + 6 * px[i] - 4 * px[c] + px[e];
      const gz = pz[a] - 4 * pz[b] + 6 * pz[i] - 4 * pz[c] + pz[e];
      const g = gx * nx[i] + gz * nz[i];
      d[i] = Math.max(-lim[i], Math.min(lim[i], d[i] - 0.06 * g));
    }
  }
  const full = new Float64Array(n);
  for (let q = 0; q < n; q++) {
    const f = q / step, i0 = Math.floor(f) % m, i1 = (i0 + 1) % m, w = f - Math.floor(f);
    full[q] = d[i0] * (1 - w) + d[i1] * w;
  }
  return smoothArray(full, 2, 2);
}

// ---------- runtime helpers ----------
export class TrackLocator {
  constructor(t) { this.t = t; this.i = 0; }
  reset(i = 0) { this.i = i; }
  // fills out {i, s, d}; d positive = left of centreline
  locate(x, z, out = {}, wide = false) {
    const t = this.t, n = t.count;
    let bi = this.i, bd = Infinity;
    const range = wide ? (n >> 1) : 40;
    for (let k = -range; k <= range; k++) {
      const q = ((this.i + k) % n + n) % n;
      const dx = x - t.x[q], dz = z - t.z[q];
      const dd = dx * dx + dz * dz;
      if (dd < bd) { bd = dd; bi = q; }
    }
    this.i = bi;
    const dx = x - t.x[bi], dz = z - t.z[bi];
    const along = dx * t.tx[bi] + dz * t.tz[bi];
    out.i = bi;
    out.s = ((bi * t.ds + along) % t.length + t.length) % t.length;
    out.d = dx * t.tz[bi] - dz * t.tx[bi];
    return out;
  }
}

export function sampleAt(t, s, out = {}) {
  const n = t.count;
  const f = (((s % t.length) + t.length) % t.length) / t.ds;
  const i0 = Math.floor(f) % n, i1 = (i0 + 1) % n, w = f - Math.floor(f);
  out.x = t.x[i0] * (1 - w) + t.x[i1] * w;
  out.z = t.z[i0] * (1 - w) + t.z[i1] * w;
  let tx = t.tx[i0] * (1 - w) + t.tx[i1] * w, tz = t.tz[i0] * (1 - w) + t.tz[i1] * w;
  const l = Math.hypot(tx, tz); tx /= l; tz /= l;
  out.tx = tx; out.tz = tz; out.nx = tz; out.nz = -tx;
  out.k = t.k[i0] * (1 - w) + t.k[i1] * w;
  out.race = t.race[i0] * (1 - w) + t.race[i1] * w;
  out.wallL = t.wallL[i0] * (1 - w) + t.wallL[i1] * w;
  out.wallR = t.wallR[i0] * (1 - w) + t.wallR[i1] * w;
  out.i = i0;
  return out;
}

export function pointAt(t, s, d, out = {}) {
  sampleAt(t, s, out);
  out.px = out.x + out.nx * d;
  out.pz = out.z + out.nz * d;
  out.heading = Math.atan2(out.tx, out.tz);
  return out;
}
