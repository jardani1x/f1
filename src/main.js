// Veloce GP — game bootstrap & loop.
import * as THREE from 'three';
import { View, TIERS, detectTier } from './render/scene.js';
import { loadAll, prepareTrack, makeRacingLine, scatterTrees, CarFactory, makeBlob, setCarLod } from './render/assets.js';
import { CameraRig, CAM_MODES } from './render/cameras.js';
import { World, STEP } from './sim/world.js';
import { Input, DriverControl } from './input/input.js';
import { AudioEngine } from './audio/audio.js';
import { TEAMS, DRIVERS } from './data/teams.js';
import { Hud, fmtTime } from './ui/hud.js';

const $ = (id) => document.getElementById(id);
const isTouch = matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;

// ---------------------------------------------------------------- settings & persistence
const DEFAULTS = {
  steerMode: 'drag', sens: 1, tc: true, abs: true, steeringAssist: true, autoGear: true,
  quality: 'auto', camera: 'chase', volume: 0.8, laps: 3, opponents: 7, difficulty: 1, team: 0, telemetry: false,
};
const DIFFS = [{ name: 'ROOKIE', v: 0.9 }, { name: 'PRO', v: 0.95 }, { name: 'ELITE', v: 0.975 }, { name: 'LEGEND', v: 0.995 }];
const store = {
  get(k, d) { try { const v = localStorage.getItem('veloce.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('veloce.' + k, JSON.stringify(v)); } catch { /* storage full or blocked */ } },
};
const settings = Object.assign({}, DEFAULTS, store.get('settings', {}));
const saveSettings = () => store.set('settings', settings);

// ---------------------------------------------------------------- state
let view, assets, trackView, factory, hud, rig;
const input = new Input();
const control = new DriverControl();
const audio = new AudioEngine();
let world = null, carObjs = [], blobs = [], ghostObj = null;
let state = 'loading';     // loading | menu | playing | paused | results
let mode = 'race';
let acc = 0, last = performance.now(), fps = 60;
let prev = [];
let impactShake = 0;
let ghost = null, recording = [], recTimer = 0, lastCrossings = 0;
let bestLapRef = null;     // reference lap trace for live delta {time, s[], t[], pts[]}
let sectorBests = { all: [Infinity, Infinity, Infinity], me: [Infinity, Infinity, Infinity] };
let teamsForEntries = [], namesForEntries = [];
let resultsTimer = 0;

// ---------------------------------------------------------------- boot
// Mobile browsers (iOS Safari ignores user-scalable=no) zoom on pinch, double-tap and long-press.
// Block those gestures everywhere except scrollable menus, and snap back if a zoom slips through.
function lockZoom() {
  const inMenu = e => e.target.closest?.('.menu-body');
  const opts = { passive: false };
  document.addEventListener('touchstart', e => { if (e.touches.length > 1) e.preventDefault(); }, opts);
  document.addEventListener('touchmove', e => { if (e.touches.length > 1 || !inMenu(e)) e.preventDefault(); }, opts);
  let lastEnd = 0;
  document.addEventListener('touchend', e => {
    const now = e.timeStamp;
    // a second tap within 350 ms is a double-tap zoom; menu buttons keep their click
    if (now - lastEnd < 350 && !e.target.closest?.('button')) e.preventDefault();
    lastEnd = now;
  }, opts);
  for (const g of ['gesturestart', 'gesturechange', 'gestureend']) document.addEventListener(g, e => e.preventDefault(), opts);
  document.addEventListener('contextmenu', e => e.preventDefault());
  document.addEventListener('selectstart', e => e.preventDefault());
  document.addEventListener('dblclick', e => e.preventDefault(), opts);
  // if the page did get zoomed, re-applying the viewport meta makes iOS reset the scale
  const vv = window.visualViewport, meta = document.querySelector('meta[name=viewport]');
  if (vv && meta) vv.addEventListener('resize', () => {
    if (vv.scale > 1.01) {
      const c = meta.content;
      meta.content = c + ', minimum-scale=1';
      requestAnimationFrame(() => { meta.content = c; });
    }
  });
}

async function boot() {
  lockZoom();
  const tierIdx = settings.quality === 'auto' ? detectTier() : +settings.quality;
  view = new View($('view'), tierIdx);
  rig = new CameraRig(view.camera);
  const bar = $('loadBar');
  assets = await loadAll(p => { bar.style.width = (p * 80).toFixed(0) + '%'; });
  $('loadText').textContent = 'Building circuit…';
  await new Promise(r => setTimeout(r, 30));
  trackView = prepareTrack(assets.track, view.tier, view.maxAniso, view.scene.environment);
  view.scene.add(trackView.root, makeRacingLine(assets.trackData));
  view.scene.add(scatterTrees(assets.props, assets.trackData, view.tier.trees));
  factory = new CarFactory(assets.car, view.tier, view.scene.environment);
  hud = new Hud(assets.trackData);
  input.bindTouch($('touch'));
  input.setMode(settings.steerMode); input.sens = settings.sens;
  // sensor permission must come from a gesture: re-arm tilt on the first tap after a reload
  if (settings.steerMode === 'tilt') {
    // touchend/click count as user activation on iOS (pointerdown does not)
    const arm = () => { removeEventListener('touchend', arm, true); removeEventListener('click', arm, true); input.enableTilt(); };
    addEventListener('touchend', arm, true); addEventListener('click', arm, true);
  }
  bar.style.width = '100%';
  newSession('race', true);
  view.renderer.compile(view.scene, view.camera);   // pre-compile shaders: no hitch at lights out
  $('loading').classList.add('hidden');
  state = 'menu';
  showMainMenu();
  requestAnimationFrame(loop);
  setupLifecycle();
}

function setupLifecycle() {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { if (state === 'playing') pause(); audio.suspend(); }
    else if (state === 'playing') audio.resume();
  });
  const checkOrient = () => $('rotate').classList.toggle('active', isTouch && innerHeight > innerWidth);
  addEventListener('resize', checkOrient); checkOrient();
  $('pauseBtn').addEventListener('pointerdown', e => { e.preventDefault(); pause(); });
  $('camBtn').addEventListener('pointerdown', e => { e.preventDefault(); cycleCam(); });
}

async function goFullscreen() {
  try {
    if (isTouch && document.documentElement.requestFullscreen && !document.fullscreenElement) {
      await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      await screen.orientation?.lock?.('landscape').catch(() => {});
    }
  } catch { /* iOS Safari has no element fullscreen; home-screen PWA is fullscreen already */ }
}

// ---------------------------------------------------------------- sessions
function liveryFor(teamIdx) { const t = TEAMS[teamIdx % TEAMS.length]; return { primary: t.primary, accent: t.accent, helmet: t.helmet, compound: '#e10600' }; }

function clearCars() {
  for (const o of carObjs) view.scene.remove(o);
  for (const b of blobs) view.scene.remove(b);
  if (ghostObj) view.scene.remove(ghostObj);
  carObjs = []; blobs = []; ghostObj = null;
}

function newSession(m, showroom = false) {
  mode = m;
  clearCars();
  world = new World(assets.trackData, { mode: m, laps: settings.laps, opponents: settings.opponents, difficulty: DIFFS[settings.difficulty].v });
  const others = TEAMS.map((_, i) => i).filter(i => i !== settings.team);
  teamsForEntries = []; namesForEntries = [];
  let k = 0;
  for (const e of world.entries) {
    const ti = e.isPlayer ? settings.team : others[k % others.length];
    teamsForEntries.push(TEAMS[ti]);
    namesForEntries.push(e.isPlayer ? 'YOU' : DRIVERS[(k + 3) % DRIVERS.length].split(' ')[1].slice(0, 3));
    if (!e.isPlayer) k++;
    const obj = factory.create(liveryFor(ti));
    view.scene.add(obj); carObjs.push(obj);
    const blob = makeBlob(); view.scene.add(blob); blobs.push(blob);
  }
  const p = world.player.car;
  p.tc = settings.tc; p.abs = settings.abs; p.autoGear = settings.autoGear;
  control.reset();
  prev = world.entries.map(e => ({ x: e.car.x, z: e.car.z, h: e.car.heading }));
  acc = 0; impactShake = 0; recording = []; recTimer = 0; lastCrossings = world.player.crossings;
  sectorBests = { all: [Infinity, Infinity, Infinity], me: [Infinity, Infinity, Infinity] };
  bestLapRef = null; resultsTimer = 0;
  trackView.setLights(0);
  ghost = null;
  if (m === 'trial') {
    ghost = store.get('ghost', null);
    if (ghost) { ghostObj = factory.create(liveryFor(0), { ghost: true }); view.scene.add(ghostObj); bestLapRef = ghost; }
  }
  $('touch').classList.toggle('manual', !settings.autoGear);
  rig.setMode(settings.camera);
  if (!showroom) {
    hud.show(true);
    $('touch').classList.toggle('hidden', !isTouch);
    hud.setLights(0, false);
    if (m === 'race') {
      const w = world;
      setTimeout(() => { if (world === w && w.state === 'grid' && state === 'playing') w.startLights(); }, 1800);
    } else hud.message('TIME TRIAL<span class="big">GO</span>', 'green', 1.5);
  }
}

async function startGame(m) {
  await audio.unlock();
  audio.setVolume(settings.volume);
  goFullscreen();
  $('menu').classList.add('hidden');
  newSession(m);
  state = 'playing'; last = performance.now();
}

function pause() {
  if (state !== 'playing') return;
  state = 'paused';
  $('touch').classList.add('hidden');
  showPauseMenu();
}
function resume() {
  $('menu').classList.add('hidden');
  $('touch').classList.toggle('hidden', !isTouch);
  state = 'playing'; last = performance.now(); acc = 0;
  audio.resume();
}
function quitToMenu() {
  hud.show(false); $('touch').classList.add('hidden');
  newSession('race', true);
  state = 'menu'; showMainMenu();
}
function cycleCam() { settings.camera = rig.next(); saveSettings(); }

// ---------------------------------------------------------------- loop
function loop(now) {
  requestAnimationFrame(loop);
  let dt = (now - last) / 1000; last = now;
  if (dt > 0.1) dt = 0.1;
  fps = fps * 0.95 + (1 / Math.max(dt, 1e-3)) * 0.05;
  view.adapt(dt * 1000);
  if (state === 'playing') stepGame(dt);
  else acc = 0;
  render(dt);
}

function stepGame(dt) {
  const raw = input.poll();
  const pe = world.player, pc = pe.car;
  if (input.consume('pause')) { pause(); return; }
  if (input.consume('cam')) cycleCam();
  if (input.consume('restart')) { newSession(mode); return; }
  if (input.consume('drs') && pe.drsAvail) pc.drsOpen = !pc.drsOpen;
  if (input.consume('ers')) pc.ersOn = !pc.ersOn;
  if (input.consume('up')) pc.shift(1);
  if (input.consume('down')) pc.shift(-1);
  if (pc.drsOpen && (raw.brake > 0.1 || !pe.drsAvail || world.inDrsZone(pe.s) < 0)) pc.drsOpen = false;
  if (pc.ersEnergy <= 0) pc.ersOn = false;

  acc += dt;
  let steps = 0;
  while (acc >= STEP && steps < 10) {
    for (let i = 0; i < world.entries.length; i++) { const c = world.entries[i].car; prev[i].x = c.x; prev[i].z = c.z; prev[i].h = c.heading; }
    control.apply(pc, raw, STEP, { steering: settings.steeringAssist });
    world.step(STEP);
    acc -= STEP; steps++;
    recordLap();
  }
  if (steps === 10) acc = 0;
  handleEvents();
  if (world.state === 'finished' && mode === 'race') {
    resultsTimer += dt;
    if (resultsTimer > 3) showResults();
  }
}

function recordLap() {
  const p = world.player;
  if (p.crossings !== lastCrossings) { recording = []; recTimer = 0; lastCrossings = p.crossings; }
  if (p.crossings < 1) return;
  recTimer += STEP;
  if (recTimer >= 0.05 || recording.length === 0) {
    recTimer = 0;
    recording.push([+(world.raceTime - p.lapStart).toFixed(3), +p.car.x.toFixed(2), +p.car.z.toFixed(2), +p.car.heading.toFixed(4), +p.s.toFixed(1)]);
  }
}

function handleEvents() {
  const p = world.player;
  for (const ev of world.events) {
    switch (ev.type) {
      case 'light':
        hud.setLights(ev.n, true); trackView.setLights(ev.n); audio.beep(520, 0.09, 0.06); break;
      case 'go':
        hud.setLights(0, true); trackView.setLights(0); hud.message('LIGHTS OUT<span class="big">GO GO GO</span>', 'green', 1.6);
        setTimeout(() => hud.setLights(0, false), 900); break;
      case 'invalid': hud.message('TRACK LIMITS<span class="big">LAP INVALIDATED</span>', 'red', 2.2); break;
      case 'sector': {
        const i = ev.n - 1;
        if (ev.time < sectorBests.me[i]) sectorBests.me[i] = ev.time;
        if (ev.time < sectorBests.all[i]) sectorBests.all[i] = ev.time;
        break;
      }
      case 'lap': {
        const e = world.entries[ev.id];
        if (ev.valid && e.lastLap) e.lastLap.sectors.forEach((st, i) => { if (st < sectorBests.all[i]) sectorBests.all[i] = st; });
        if (ev.id !== p.id) break;
        const st = p.lastLap.sectors[2];
        if (st != null && st < sectorBests.me[2]) sectorBests.me[2] = st;
        if (ev.pb) {
          const trace = { time: ev.time, s: recording.map(r => r[4]), t: recording.map(r => r[0]), pts: recording.slice() };
          if (mode === 'trial') {
            const stored = store.get('ghost', null);
            if (!stored || ev.time < stored.time) {
              store.set('ghost', trace);
              ghost = trace; bestLapRef = trace;
              if (!ghostObj) { ghostObj = factory.create(liveryFor(0), { ghost: true }); view.scene.add(ghostObj); }
              hud.message(`NEW PERSONAL BEST<span class="big">${fmtTime(ev.time)}</span>`, 'purple', 3);
            } else hud.message(`LAP ${fmtTime(ev.time)}`, '', 2);
          } else {
            bestLapRef = trace;
            const fastest = world.entries.every(o => o === p || !(o.bestLap < ev.time));
            hud.message(`${fastest ? 'FASTEST LAP' : 'PERSONAL BEST'}<span class="big">${fmtTime(ev.time)}</span>`, fastest ? 'purple' : 'green', 2.6);
          }
        } else if (!ev.valid) hud.message(`LAP ${fmtTime(ev.time)}<span class="big">DELETED</span>`, 'red', 2);
        else hud.message(`LAP ${fmtTime(ev.time)}`, '', 2);
        if (mode === 'race' && p.crossings === world.laps && !p.finished) setTimeout(() => hud.message('FINAL LAP', '', 2), 2300);
        break;
      }
      case 'finish':
        if (ev.id === p.id) hud.message(`CHEQUERED FLAG<span class="big">P${ev.pos}</span>`, ev.pos === 1 ? 'purple' : 'green', 4);
        break;
      case 'impact':
        if (ev.id === p.id) { impactShake = Math.max(impactShake, ev.strength * 2); audio.impact(ev.strength); navigator.vibrate?.(Math.round(30 + 60 * ev.strength)); }
        break;
      case 'contact':
        if ((ev.a === p.id || ev.b === p.id) && ev.strength > 0.15) { impactShake = Math.max(impactShake, ev.strength); audio.impact(ev.strength * 0.6); }
        break;
    }
  }
  world.events.length = 0;
  if (p.drsAvail && !p.drsWasAvail && mode === 'race') hud.message('DRS ENABLED', 'green', 1.2);
  p.drsWasAvail = p.drsAvail;
}

// live delta vs the reference lap at the same track distance
function lapDelta() {
  const p = world.player;
  if (!bestLapRef || p.crossings < 1) return null;
  const s = p.s, S = bestLapRef.s, Tt = bestLapRef.t;
  if (!S || S.length < 2 || s < S[0] || s > S[S.length - 1]) return null;
  let lo = 0, hi = S.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (S[mid] <= s) lo = mid; else hi = mid; }
  const w = (s - S[lo]) / Math.max(1e-3, S[hi] - S[lo]);
  return (world.raceTime - p.lapStart) - (Tt[lo] + (Tt[hi] - Tt[lo]) * w);
}

function sectorClass(i, t) {
  if (t <= sectorBests.all[i] + 1e-6) return 'p';
  if (t <= sectorBests.me[i] + 1e-6) return 'g';
  return 'y';
}

// ---------------------------------------------------------------- render
const tmpDir = new THREE.Vector3();
function render(dt) {
  const alpha = state === 'playing' ? acc / STEP : 1;
  const E = world.entries;
  const now = performance.now();
  for (let i = 0; i < E.length; i++) {
    const e = E[i], c = e.car, o = carObjs[i], pr = prev[i];
    let dh = c.heading - pr.h; while (dh > Math.PI) dh -= 2 * Math.PI; while (dh < -Math.PI) dh += 2 * Math.PI;
    o.position.set(pr.x + (c.x - pr.x) * alpha, 0, pr.z + (c.z - pr.z) * alpha);
    o.rotation.y = pr.h + dh * alpha;
    const ud = o.userData;
    // body pitch/roll from load transfer + kerb chatter
    ud.body.rotation.set(Math.max(-0.02, Math.min(0.02, c.ax * 0.0011)), 0, Math.max(-0.02, Math.min(0.02, -c.ay * 0.0008)));
    ud.body.position.y = e.surface === 1 ? Math.sin(now * 0.09 + i) * 0.008 : 0;
    for (const name in ud.wheels) {
      const w = ud.wheels[name];
      w.spin.rotation.x = c.wheelRot;
      if (name[6] === 'F') w.pivot.rotation.y = c.steerAngle;
    }
    if (ud.flap) ud.flap.rotation.x += ((c.drsOpen ? 0.75 : 0) - ud.flap.rotation.x) * Math.min(1, dt * 12);
    blobs[i].position.set(o.position.x, 0.02, o.position.z); blobs[i].rotation.z = o.rotation.y;
    const cp = view.camera.position;
    setCarLod(o, !e.isPlayer && Math.hypot(o.position.x - cp.x, o.position.z - cp.z) > 60);
    const hideDriver = e.isPlayer && rig.inCockpit && state !== 'menu' && state !== 'results';
    for (const m of ud.body.children) if (m.userData.driver) m.visible = !hideDriver;
  }
  // ghost car playback
  if (ghostObj) {
    const p = world.player, pts = ghost?.pts;
    if (pts && pts.length > 2 && p.crossings >= 1 && state !== 'menu') {
      const t = world.raceTime - p.lapStart;
      let k = Math.min(pts.length - 2, Math.max(0, Math.floor(t / 0.05)));
      while (k < pts.length - 2 && pts[k + 1][0] < t) k++;
      while (k > 0 && pts[k][0] > t) k--;
      const a = pts[k], b = pts[k + 1];
      const w = Math.max(0, Math.min(1, (t - a[0]) / Math.max(1e-3, b[0] - a[0])));
      let dh = b[3] - a[3]; while (dh > Math.PI) dh -= 2 * Math.PI; while (dh < -Math.PI) dh += 2 * Math.PI;
      ghostObj.position.set(a[1] + (b[1] - a[1]) * w, 0, a[2] + (b[2] - a[2]) * w);
      ghostObj.rotation.y = a[3] + dh * w;
      ghostObj.visible = t < ghost.time + 0.5 && Math.hypot(ghostObj.position.x - p.car.x, ghostObj.position.z - p.car.z) > 2.5;
    } else ghostObj.visible = false;
  }

  const pe = world.player, pObj = carObjs[pe.id], pc = pe.car;
  if (state === 'menu' || state === 'results') rig.orbitAround(dt, pObj.position);
  else { impactShake *= Math.pow(0.02, dt); rig.update(dt, pObj, pc, pe.surface || 0, impactShake); }
  view.followSun(pObj.position.x, pObj.position.z);
  view.render();

  if (audio.enabled) {
    const cam = view.camera;
    cam.getWorldDirection(tmpDir);
    const near = E.filter(e => !e.isPlayer)
      .map(e => ({ x: e.car.x, z: e.car.z, rpm: e.car.rpm, throttle: e.car.throttle, d: Math.hypot(e.car.x - pc.x, e.car.z - pc.z) }))
      .sort((a, b) => a.d - b.d).slice(0, 3).filter(o => o.d < 250);
    const T = assets.trackData;
    const crowdDist = Math.min(Math.hypot(pc.x - T.x[0], pc.z - T.z[0]), 400);
    audio.update(dt, {
      rpm: pc.rpm, throttle: state === 'menu' ? 0.05 : pc.throttle, speed: pc.speed, gear: pc.gear,
      slipF: pc.slipF, slipR: pc.slipR, lockup: pc.lockup, surface: pe.surface || 0, ersOn: pc.ersOn,
      inCockpit: rig.inCockpit, paused: state !== 'playing',
      lx: cam.position.x, ly: cam.position.y, lz: cam.position.z, fx: tmpDir.x, fz: tmpDir.z,
      others: near, crowd: 1 - crowdDist / 400,
    });
  }
  if (state === 'playing') {
    hud.update(dt, {
      world, player: pe, teams: teamsForEntries, names: namesForEntries,
      ghostDelta: lapDelta(),
      bestRef: mode === 'trial' ? (bestLapRef?.time ?? null) : (isFinite(pe.bestLap) ? pe.bestLap : null),
      sectorClass, debug: settings.telemetry, fps, tierName: view.tier.name, dynScale: view.dynScale,
    });
  }
}

// ---------------------------------------------------------------- menus
function menu(html, bind) {
  $('menu').classList.remove('hidden');
  const body = $('menuBody'); body.innerHTML = html;
  body.querySelectorAll('[data-a]').forEach(b => b.addEventListener('click', e => { e.preventDefault(); bind(b.dataset.a, b); }));
}
const btn = (a, label, val = '', cls = '', sub = '') =>
  `<button class="mbtn ${cls}" data-a="${a}"><span>${label}${sub ? `<small>${sub}</small>` : ''}</span><span class="val">${val}</span></button>`;

function showMainMenu() {
  const best = store.get('ghost', null);
  menu(
    btn('race', 'RACE', '', 'primary', `${settings.opponents} rivals · ${settings.laps} laps · ${DIFFS[settings.difficulty].name}`) +
    btn('trial', 'TIME TRIAL', best ? fmtTime(best.time) : '', '', best ? 'Chase your ghost' : 'Set a lap, then race your ghost') +
    btn('setup', 'RACE SETUP', TEAMS[settings.team].short) + btn('settings', 'SETTINGS') + btn('help', 'HOW TO PLAY'),
    a => {
      if (a === 'race') startGame('race');
      else if (a === 'trial') startGame('trial');
      else if (a === 'setup') showSetup();
      else if (a === 'settings') showSettings(showMainMenu);
      else if (a === 'help') showHelp(showMainMenu);
    });
}

function showSetup() {
  menu(
    `<div class="mtitle">RACE SETUP</div>` +
    btn('team', 'TEAM', TEAMS[settings.team].name) + btn('opp', 'OPPONENTS', settings.opponents) + btn('laps', 'LAPS', settings.laps) +
    btn('diff', 'AI DIFFICULTY', DIFFS[settings.difficulty].name) + btn('back', 'BACK', '', 'primary'),
    a => {
      const cyc = (arr, v) => arr[(arr.indexOf(v) + 1) % arr.length];
      if (a === 'team') { settings.team = (settings.team + 1) % TEAMS.length; saveSettings(); newSession('race', true); }
      if (a === 'opp') settings.opponents = cyc([3, 5, 7, 9], settings.opponents);
      if (a === 'laps') settings.laps = cyc([1, 3, 5, 8, 12], settings.laps);
      if (a === 'diff') settings.difficulty = (settings.difficulty + 1) % DIFFS.length;
      saveSettings();
      if (a === 'back') { newSession('race', true); showMainMenu(); } else showSetup();
    });
}

function showSettings(back) {
  const onOff = v => v ? 'ON' : 'OFF';
  const q = settings.quality === 'auto' ? `AUTO · ${view.tier.name}` : TIERS[+settings.quality].name;
  menu(
    `<div class="mtitle">CONTROLS</div>` +
    btn('steer', 'STEERING', { drag: 'DRAG PAD', tilt: 'TILT', buttons: 'BUTTONS' }[settings.steerMode]) +
    btn('sens', 'STEER SENSITIVITY', settings.sens.toFixed(1)) +
    (settings.steerMode === 'tilt' ? btn('cal', 'CALIBRATE TILT', 'hold level, tap') : '') +
    `<div class="mtitle">ASSISTS</div>` +
    btn('tc', 'TRACTION CONTROL', onOff(settings.tc)) + btn('abs', 'ANTI-LOCK BRAKES', onOff(settings.abs)) +
    btn('sa', 'STEERING ASSIST', onOff(settings.steeringAssist)) + btn('gear', 'GEARBOX', settings.autoGear ? 'AUTO' : 'MANUAL') +
    `<div class="mtitle">VIDEO & AUDIO</div>` +
    btn('q', 'GRAPHICS', q, '', 'applies after reload') + btn('cam', 'DEFAULT CAMERA', settings.camera.toUpperCase()) +
    btn('vol', 'VOLUME', Math.round(settings.volume * 100) + '%') + btn('tel', 'TELEMETRY OVERLAY', onOff(settings.telemetry)) +
    btn('reset', 'RESET BEST LAP & GHOST') + btn('back', 'BACK', '', 'primary'),
    async a => {
      if (a === 'steer') {
        settings.steerMode = { drag: 'tilt', tilt: 'buttons', buttons: 'drag' }[settings.steerMode];
        if (settings.steerMode === 'tilt' && !(await input.enableTilt())) settings.steerMode = 'buttons';
        input.setMode(settings.steerMode);
      }
      if (a === 'sens') { settings.sens = +(settings.sens >= 1.6 ? 0.6 : settings.sens + 0.2).toFixed(1); input.sens = settings.sens; }
      if (a === 'cal') { await input.enableTilt(); input.calibrateTilt(); }
      if (a === 'tc') settings.tc = !settings.tc;
      if (a === 'abs') settings.abs = !settings.abs;
      if (a === 'sa') settings.steeringAssist = !settings.steeringAssist;
      if (a === 'gear') settings.autoGear = !settings.autoGear;
      if (a === 'q') { const order = ['auto', '0', '1', '2', '3']; settings.quality = order[(order.indexOf(String(settings.quality)) + 1) % order.length]; }
      if (a === 'cam') { settings.camera = CAM_MODES[(CAM_MODES.indexOf(settings.camera) + 1) % CAM_MODES.length]; rig.setMode(settings.camera); }
      if (a === 'vol') { settings.volume = settings.volume >= 1 ? 0 : Math.round((settings.volume + 0.2) * 10) / 10; audio.setVolume(settings.volume); }
      if (a === 'tel') settings.telemetry = !settings.telemetry;
      if (a === 'reset') store.set('ghost', null);
      const c = world.player.car; c.tc = settings.tc; c.abs = settings.abs; c.autoGear = settings.autoGear;
      $('touch').classList.toggle('manual', !settings.autoGear);
      saveSettings();
      if (a === 'back') back(); else showSettings(back);
    });
}

function showHelp(back) {
  menu(`<div class="mtitle">HOW TO PLAY</div><div class="mtext">
    <b>Steer</b> — drag left/right anywhere on the left half (tilt or buttons in Settings).<br>
    <b>Throttle / Brake</b> — big pads bottom-right (with tilt steering the brake moves bottom-left). Hold brake when stopped to reverse.<br>
    <b>DRS</b> — opens the rear wing in the DRS zones (race: within 1.0 s of the car ahead at detection).<br>
    <b>ERS</b> — electric boost; recharges under braking.<br>
    <b>CAM</b> — chase, far chase, T-cam, cockpit, nose.<br><br>
    Grip is a budget shared between braking, turning and accelerating. Brake in a straight line, ease off the brake as you turn in,
    and feed in the throttle on exit. Braking loads the front tyres and lightens the rear; too much throttle mid-corner steps the rear out.
    Downforce means more grip the faster you go. Keep the car inside the white lines or the lap is deleted.<br><br>
    Keyboard: arrows/WASD, Space brake, D DRS, E ERS, C camera, Shift/Q gears, R restart, Esc pause. Gamepads supported.</div>` +
    btn('back', 'BACK', '', 'primary'), () => back());
}

function showPauseMenu() {
  menu(`<div class="mtitle">PAUSED</div>` + btn('resume', 'RESUME', '', 'primary') + btn('restart', 'RESTART') +
    btn('settings', 'SETTINGS') + btn('help', 'HOW TO PLAY') + btn('quit', 'QUIT TO MENU'),
    a => {
      if (a === 'resume') resume();
      if (a === 'restart') { $('menu').classList.add('hidden'); newSession(mode); state = 'playing'; last = performance.now(); $('touch').classList.toggle('hidden', !isTouch); }
      if (a === 'settings') showSettings(showPauseMenu);
      if (a === 'help') showHelp(showPauseMenu);
      if (a === 'quit') quitToMenu();
    });
}

function showResults() {
  state = 'results';
  hud.show(false); $('touch').classList.add('hidden');
  const order = world.order, leader = order[0];
  let rows = '';
  order.forEach((e, i) => {
    const t = teamsForEntries[e.id];
    const res = e.finished ? (i === 0 ? fmtTime(e.finishTime) : '+' + (e.finishTime - leader.finishTime).toFixed(3)) : `+${Math.max(1, world.laps - Math.max(0, e.crossings - 1))} LAP`;
    rows += `<tr class="${e.isPlayer ? 'me' : ''}"><td>${i + 1}</td><td><span class="sw" style="background:${t.primary}"></span>${e.isPlayer ? 'YOU' : t.name}</td><td>${res}</td><td>${fmtTime(e.bestLap)}</td></tr>`;
  });
  menu(`<div class="mtitle">RACE CLASSIFICATION</div><table class="res">${rows}</table>` +
    btn('again', 'RACE AGAIN', '', 'primary') + btn('menu', 'MAIN MENU'),
    a => {
      if (a === 'again') { $('menu').classList.add('hidden'); newSession('race'); state = 'playing'; last = performance.now(); }
      else quitToMenu();
    });
}

boot().catch(err => {
  console.error(err);
  $('loadText').textContent = 'Failed to load: ' + err.message;
});

// dev-only inspection hook (stripped from production builds)
if (import.meta.env.DEV) window.__veloce = { get view() { return view; }, get world() { return world; }, get audio() { return audio; }, get input() { return input; } };
