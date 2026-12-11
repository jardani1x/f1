// Procedural canvas textures: asphalt (albedo + normal + roughness), grass, sponsor banners, crowd.
import * as THREE from 'three';

function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }

function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

function noiseField(size, cells, seed) {
  const r = rng(seed);
  const g = new Float32Array(cells * cells).map(() => r());
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const fx = x / size * cells, fy = y / size * cells;
    const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    const a = g[(y0 % cells) * cells + x0 % cells], b = g[(y0 % cells) * cells + (x0 + 1) % cells];
    const c = g[((y0 + 1) % cells) * cells + x0 % cells], d = g[((y0 + 1) % cells) * cells + (x0 + 1) % cells];
    out[y * size + x] = (a * (1 - sx) + b * sx) * (1 - sy) + (c * (1 - sx) + d * sx) * sy;
  }
  return out;
}

function toTexture(c, srgb, repeat = true, aniso = 8) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = aniso;
  t.flipY = false;
  return t;
}

export function makeAsphalt(size = 512, aniso = 8, light = false) {
  const n1 = noiseField(size, 64, 11), n2 = noiseField(size, 16, 12), n3 = noiseField(size, 4, 13);
  const r = rng(light ? 77 : 99);
  const h = new Float32Array(size * size);
  const col = canvas(size, size), ctx = col.getContext('2d');
  const img = ctx.createImageData(size, size);
  const rough = canvas(size, size), rctx = rough.getContext('2d');
  const rimg = rctx.createImageData(size, size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x;
    const grain = r();
    const stone = grain > 0.93 ? 0.35 : 0;
    const u = x / size;   // across the track: rubbered racing groove darker in the middle
    const wear = light ? 0 : Math.exp(-Math.pow((u - 0.5) / 0.22, 2)) * 0.35;
    const v = 0.36 + n1[i] * 0.16 + n2[i] * 0.1 + n3[i] * 0.08 + grain * 0.08 + stone - wear * 0.45;
    h[i] = n1[i] * 0.6 + grain * 0.5 + stone;
    const c = Math.max(0, Math.min(255, v * (light ? 150 : 96)));
    img.data[i * 4] = c; img.data[i * 4 + 1] = c; img.data[i * 4 + 2] = c * 1.03; img.data[i * 4 + 3] = 255;
    const ro = Math.max(0, Math.min(255, (0.78 + n2[i] * 0.18 - wear * 0.5 - stone * 0.3) * 255));
    rimg.data[i * 4] = ro; rimg.data[i * 4 + 1] = ro; rimg.data[i * 4 + 2] = ro; rimg.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0); rctx.putImageData(rimg, 0, 0);
  const nrm = canvas(size, size), nctx = nrm.getContext('2d');
  const nimg = nctx.createImageData(size, size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x;
    const hl = h[y * size + (x - 1 + size) % size], hr = h[y * size + (x + 1) % size];
    const hu = h[((y - 1 + size) % size) * size + x], hd = h[((y + 1) % size) * size + x];
    let nx = (hl - hr) * 2.2, ny = (hu - hd) * 2.2, nz = 1;
    const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
    nimg.data[i * 4] = (nx * 0.5 + 0.5) * 255; nimg.data[i * 4 + 1] = (ny * 0.5 + 0.5) * 255;
    nimg.data[i * 4 + 2] = (nz * 0.5 + 0.5) * 255; nimg.data[i * 4 + 3] = 255;
  }
  nctx.putImageData(nimg, 0, 0);
  return { map: toTexture(col, true, true, aniso), normalMap: toTexture(nrm, false, true, aniso), roughnessMap: toTexture(rough, false, true, aniso) };
}

export function makeGrass(size = 512, aniso = 8, stripes = true) {
  const n1 = noiseField(size, 32, 21), n2 = noiseField(size, 8, 22), n3 = noiseField(size, 128, 23);
  const c = canvas(size, size), ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const i = y * size + x;
    const stripe = stripes ? ((Math.floor(y / (size / 4)) % 2) ? 0.06 : -0.04) : 0;
    const v = 0.75 + n1[i] * 0.2 + n2[i] * 0.25 + n3[i] * 0.15 + stripe;
    img.data[i * 4] = 62 * v; img.data[i * 4 + 1] = 112 * v; img.data[i * 4 + 2] = 38 * v; img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return toTexture(c, true, true, aniso);
}

const BRANDS = [
  { name: 'VELOX ENERGY', bg: ['#0a0f1c', '#13284f'], fg: '#ffd21f' },
  { name: 'NORTHWIND', bg: ['#dfe4ea', '#ffffff'], fg: '#0c2a6e' },
  { name: 'AURORA TELECOM', bg: ['#2a0b52', '#5b23c9'], fg: '#2ee6d6' },
  { name: 'KESTREL TIME', bg: ['#0b3d2a', '#0b8a5a'], fg: '#ffffff' },
];
export function makeBannerAtlas() {
  // 4 rows; each wall panel is ~15.6:1 in the world but a row is 4:1, so text is drawn squeezed horizontally.
  const W = 1024, H = 1024, c = canvas(W, H), ctx = c.getContext('2d');
  const squeeze = 4 / 15.6;
  BRANDS.forEach((b, row) => {
    const y0 = H - (row + 1) * (H / 4);     // glTF v flip + flipY=false: rows count from the bottom
    const g = ctx.createLinearGradient(0, y0, 0, y0 + H / 4);
    g.addColorStop(0, b.bg[1]); g.addColorStop(1, b.bg[0]);
    ctx.fillStyle = g; ctx.fillRect(0, y0, W, H / 4);
    ctx.save();
    ctx.translate(0, y0 + H / 8);
    ctx.scale(squeeze, 1);
    ctx.fillStyle = b.fg;
    ctx.font = 'italic 900 150px "Arial Black", Impact, sans-serif';
    ctx.textBaseline = 'middle';
    const tw = ctx.measureText(b.name).width;
    const span = W / squeeze;
    for (let k = 0; k < 2; k++) ctx.fillText(b.name, (span / 2) * (k + 0.5) - tw / 2, 6);
    ctx.restore();
  });
  return toTexture(c, true, false);
}

export function makeCrowd() {
  const W = 1024, H = 512, c = canvas(W, H), ctx = c.getContext('2d');
  ctx.fillStyle = '#1b1e26'; ctx.fillRect(0, 0, W, H);
  const r = rng(5);
  const cols = ['#e8e8e8', '#d62828', '#f4a261', '#2a9d8f', '#264653', '#e9c46a', '#1d3557', '#ffb703', '#8ecae6', '#c1121f', '#ffffff', '#ff7a00'];
  for (let row = 0; row < 10; row++) {
    const y0 = row * H / 10;
    for (let k = 0; k < 140; k++) {
      if (r() < 0.12) continue;
      const x = k * (W / 140) + r() * 3;
      ctx.fillStyle = cols[Math.floor(r() * cols.length)];
      ctx.fillRect(x, y0 + H / 10 * 0.35 + r() * 4, 5, H / 10 * 0.5);
      ctx.fillStyle = ['#f1c27d', '#c68642', '#8d5524', '#e0ac69'][Math.floor(r() * 4)];
      ctx.beginPath(); ctx.arc(x + 2.5, y0 + H / 10 * 0.3 + r() * 3, 2.6, 0, Math.PI * 2); ctx.fill();
    }
  }
  return toTexture(c, true, true);
}
