// Generates public/assets/track_data.json (single source of truth for game + Blender)
// and tools/out/track_preview.svg for a quick visual check.
import { writeFileSync, mkdirSync } from 'node:fs';
import { CIRCUIT } from '../src/data/circuit.js';
import { buildTrackData } from '../src/core/track.js';

const data = buildTrackData(CIRCUIT);
mkdirSync('public/assets', { recursive: true });
mkdirSync('tools/out', { recursive: true });
writeFileSync('public/assets/track_data.json', JSON.stringify(data));

let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
for (let i = 0; i < data.count; i++) {
  minX = Math.min(minX, data.x[i]); maxX = Math.max(maxX, data.x[i]);
  minZ = Math.min(minZ, data.z[i]); maxZ = Math.max(maxZ, data.z[i]);
}
const pad = 60;
const line = (fn) => {
  let s = '';
  for (let i = 0; i <= data.count; i++) {
    const q = i % data.count; const [x, z] = fn(q);
    s += `${i ? 'L' : 'M'}${(x - minX + pad).toFixed(1)},${(z - minZ + pad).toFixed(1)}`;
  }
  return s;
};
const off = (d) => (q) => [data.x[q] + data.tz[q] * d(q), data.z[q] - data.tx[q] * d(q)];
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${maxX - minX + 2 * pad}" height="${maxZ - minZ + 2 * pad}" style="background:#1d2b1d">
<path d="${line(off(q => data.wallL[q]))}" fill="none" stroke="#888" stroke-width="1"/>
<path d="${line(off(q => -data.wallR[q]))}" fill="none" stroke="#888" stroke-width="1"/>
<path d="${line(off(() => 0))}" fill="none" stroke="#333" stroke-width="${data.halfWidth * 2}"/>
<path d="${line(off(q => data.race[q]))}" fill="none" stroke="#f33" stroke-width="1.2"/>
<circle cx="${data.x[0] - minX + pad}" cy="${data.z[0] - minZ + pad}" r="8" fill="#fff"/>
</svg>`;
writeFileSync('tools/out/track_preview.svg', svg);

let maxK = 0; for (const k of data.k) maxK = Math.max(maxK, Math.abs(k));
console.log(`track: ${data.name} length=${data.length.toFixed(1)}m samples=${data.count} minRadius=${(1 / maxK).toFixed(1)}m`);
