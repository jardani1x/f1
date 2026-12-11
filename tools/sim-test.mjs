// Headless physics/AI validation: run a full race with every car on AI.
import { readFileSync } from 'node:fs';
import { World, STEP } from '../src/sim/world.js';
import { AIDriver } from '../src/sim/ai.js';

const track = JSON.parse(readFileSync('public/assets/track_data.json', 'utf8'));
const laps = +(process.argv[2] || 3);
const w = new World(track, { mode: 'race', laps, opponents: 7, difficulty: 0.97 });
const p = w.player;
p.ai = new AIDriver(track, w.profile, 0.99, 7);
w.startLights();
let vmax = 0, maxLat = 0, spinEvents = 0, contacts = 0, impacts = 0, offs = 0;
const wasOff = new Map();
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
  for (const ev of w.events) { if (ev.type === 'contact') contacts++; if (ev.type === 'impact') impacts++; }
  w.events.length = 0;
}
console.log(`sim time ${t.toFixed(1)}s state=${w.state} vmax=${(vmax * 3.6).toFixed(0)}km/h maxLatG=${maxLat.toFixed(2)} spinSamples=${spinEvents} offTrackEntries=${offs} contacts=${contacts} wallImpacts=${impacts}`);
for (const e of w.order) {
  const laps = e.lapTimes.map(l => l.time.toFixed(2) + (l.valid ? '' : '*')).join(' ');
  console.log(`P${e.position} car${e.id} skill=${e.ai.skill.toFixed(3)} walls=${e.wallHits} best=${isFinite(e.bestLap) ? e.bestLap.toFixed(2) : '-'} laps: ${laps}`);
}
