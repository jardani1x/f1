// Headless physics/AI validation: run a full race with every car on AI.
import { readFileSync } from 'node:fs';
import { World, STEP } from '../src/sim/world.js';
import { AIDriver } from '../src/sim/ai.js';

const track = JSON.parse(readFileSync('public/assets/track_data.json', 'utf8'));
const laps = +(process.argv[2] || 3);
const w = new World(track, { mode: 'race', laps, opponents: 7, difficulty: 0.97, seed: 1 });
const p = w.player;
p.ai = new AIDriver(track, w.profile, 0.99, 7);
w.startLights();
let vmax = 0, maxLat = 0, spinEvents = 0, contacts = 0, impacts = 0, offs = 0;
const wasOff = new Map();
// a pass counts once a car that was 4 m+ behind a rival gets 4 m+ ahead
let passes = 0, latePasses = 0;
const lead = new Map();
function countPasses() {
  for (const a of w.entries) for (const b of w.entries) {
    if (a.id >= b.id || a.finished || b.finished) continue;
    const gap = a.progress - b.progress;
    if (Math.abs(gap) < 4) continue;
    const key = a.id * 100 + b.id, sign = Math.sign(gap);
    if (lead.has(key) && lead.get(key) !== sign) { passes++; if (t > 30) latePasses++; }
    lead.set(key, sign);
  }
}
let t = 0;
while (w.state !== 'finished' && t < 60 * 20) {
  w.step(STEP); t += STEP;
  for (const e of w.entries) {
    vmax = Math.max(vmax, e.car.speed);
    maxLat = Math.max(maxLat, Math.abs(e.car.ay) / 9.81);
    if (Math.abs(e.car.r) > 1.6 && e.car.speed > 10) spinEvents++;
    if (e.offTrack && !wasOff.get(e.id)) offs++;
    wasOff.set(e.id, e.offTrack);
  }
  if (w.state === 'racing') countPasses();
  for (const ev of w.events) { if (ev.type === 'contact') contacts++; if (ev.type === 'impact') impacts++; }
  w.events.length = 0;
}
console.log(`sim time ${t.toFixed(1)}s state=${w.state} vmax=${(vmax * 3.6).toFixed(0)}km/h maxLatG=${maxLat.toFixed(2)} spinSamples=${spinEvents} offTrackEntries=${offs} contacts=${contacts} wallImpacts=${impacts}`);
console.log(`passes=${passes} passesAfter30s=${latePasses}`);
for (const e of w.order) {
  const laps = e.lapTimes.map(l => l.time.toFixed(2) + (l.valid ? '' : '*')).join(' ');
  console.log(`P${e.position} car${e.id} skill=${e.ai.skill.toFixed(3)} walls=${e.wallHits} best=${isFinite(e.bestLap) ? e.bestLap.toFixed(2) : '-'} laps: ${laps}`);
}

// fail CI when the racing stops working
const failures = [];
if (w.state !== 'finished') failures.push('race did not finish');
if (spinEvents) failures.push(`cars spun (${spinEvents} samples)`);
if (impacts) failures.push(`${impacts} wall impacts`);
if (passes < 5) failures.push(`only ${passes} passes`);
if (contacts > 400) failures.push(`too much contact (${contacts} steps)`);
if (failures.length) { console.error('FAIL: ' + failures.join(', ')); process.exit(1); }
console.log('PASS');
