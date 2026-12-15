// Loads Blender-built GLBs and prepares them for runtime: materials, textures, shadows, instancing, merging.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { makeAsphalt, makeGrass, makeBannerAtlas, makeCrowd } from './textures.js';

const BASE = import.meta.env.BASE_URL + 'assets/';

export async function loadAll(onProgress) {
  const mgr = new THREE.LoadingManager();
  mgr.onProgress = (url, a, b) => onProgress?.(a / b);
  const loader = new GLTFLoader(mgr);
  const [trackData, track, car, props] = await Promise.all([
    fetch(BASE + 'track_data.json').then(r => r.json()),
    loader.loadAsync(BASE + 'track.glb'),
    loader.loadAsync(BASE + 'car.glb'),
    loader.loadAsync(BASE + 'props.glb'),
  ]);
  return { trackData, track, car, props };
}

// three.js ignores envMapIntensity on materials lit by scene.environment, so materials that need a weaker
// sky reflection get the map assigned directly. At full strength the sky turns the road blue and wet-looking.
const ROAD_ENV = 0.25;

// ---------------------------------------------------------------- track
export function prepareTrack(gltf, tier, maxAniso, envMap) {
  const root = gltf.scene;
  const aniso = Math.min(maxAniso, tier.aniso);
  const asphalt = makeAsphalt(tier.tex, aniso, false);
  // road UVs span the full 13 m width: tile the texture so the grain is stone-sized, not fist-sized
  for (const t of Object.values(asphalt)) t.repeat.set(4, 4);
  const runoff = makeAsphalt(Math.min(256, tier.tex), aniso, true);
  const grass = makeGrass(tier.tex, aniso, true);
  const ground = makeGrass(256, aniso, false);
  const banner = makeBannerAtlas(); banner.anisotropy = aniso;
  const crowd = makeCrowd();
  const lights = [];
  const lit = new THREE.MeshStandardMaterial({ color: 0x330000, emissive: 0xff1a00, emissiveIntensity: 6, roughness: 0.3 });
  const seen = new Set();
  root.traverse(o => {
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (seen.has(m)) continue; seen.add(m);
      switch (m.name) {
        case 'Asphalt':
          Object.assign(m, { map: asphalt.map, normalMap: asphalt.normalMap, roughnessMap: asphalt.roughnessMap, roughness: 1, metalness: 0 });
          m.color.set(0xffffff); m.normalScale.set(0.35, 0.35);
          m.envMap = envMap; m.envMapIntensity = ROAD_ENV; break;
        case 'Runoff': case 'PitLane':
          Object.assign(m, { map: runoff.map, normalMap: runoff.normalMap, roughness: 0.95 });
          m.color.set(0xffffff); m.normalScale.set(0.3, 0.3);
          m.envMap = envMap; m.envMapIntensity = ROAD_ENV; break;
        case 'Grass':
          m.map = grass; m.color.set(0xffffff); m.roughness = 1; break;
        case 'Ground':
          m.map = ground; m.color.set(0xd8e8c8); m.roughness = 1;
          ground.repeat.set(1, 1); break;
        case 'Banner': m.map = banner; m.color.set(0xffffff); m.roughness = 0.55; break;
        case 'Crowd': m.map = crowd; m.color.set(0xffffff); m.roughness = 0.9; break;
        case 'Fence': m.transparent = true; m.depthWrite = false; m.opacity = 0.32; break;
      }
      if (m.map) m.needsUpdate = true;
    }
    if (o.name.startsWith('StartLight')) lights.push(o);
    const n = o.name;
    o.receiveShadow = /Road|Verge|Kerb|Line|Grid|PitLane|Ground|Wall|Stand|Pit/.test(n);
    o.castShadow = /Wall|Armco|Gantry|Pit|Stand|Poles/.test(n);
    o.matrixAutoUpdate = false; o.updateMatrix();
  });
  const offMat = lights[0]?.material;
  // merge static meshes by material + shadow flags: ~80 draw calls -> ~30 (big win on mobile CPUs)
  root.updateMatrixWorld(true);
  const groups = new Map(), victims = [];
  root.traverse(o => {
    if (!o.isMesh || o.name.startsWith('StartLight')) return;
    const key = `${o.material.uuid}|${o.castShadow}|${o.receiveShadow}|${!!o.geometry.attributes.uv}`;
    if (!groups.has(key)) groups.set(key, { mat: o.material, cast: o.castShadow, recv: o.receiveShadow, geos: [] });
    const g = o.geometry.clone().applyMatrix4(o.matrixWorld);
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
    if (!g.index) g.setIndex([...Array(g.attributes.position.count).keys()]);
    groups.get(key).geos.push(g);
    victims.push(o);
  });
  for (const o of victims) o.parent.remove(o);
  const merged = new THREE.Group();
  for (const G of groups.values()) {
    const geo = G.geos.length === 1 ? G.geos[0] : mergeGeometries(G.geos);
    if (!geo) continue;
    geo.computeBoundingSphere();
    const m = new THREE.Mesh(geo, G.mat);
    m.castShadow = G.cast; m.receiveShadow = G.recv;
    if (G.cast) m.layers.enable(1);
    m.matrixAutoUpdate = false;
    merged.add(m);
  }
  root.add(merged);
  return {
    root, lights,
    setLights(n) { // n lit columns (0..5)
      for (const l of lights) {
        const k = +l.name.split('_')[1];
        l.material = k < n ? lit : offMat;
      }
    },
  };
}

// rubber laid down along the racing line: two tyre tracks, darker where cars corner
export function makeRacingLine(T) {
  const profile = [[-1.9, 0], [-1.15, 0.7], [-0.75, 1], [-0.25, 0.65], [0.25, 0.65], [0.75, 1], [1.15, 0.7], [1.9, 0]];
  const n = T.count, M = profile.length, edge = T.halfWidth - 0.4;
  const pos = new Float32Array((n + 1) * M * 3), col = new Float32Array((n + 1) * M * 4), idx = [];
  // corner load, spread over the braking zone before and the exit after each corner
  const load = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0, w = 0;
    for (let k = -15; k <= 30; k++) { s += Math.min(1, Math.abs(T.k[(i + k + n) % n]) * 70); w++; }
    load[i] = s / w;
  }
  for (let r = 0; r <= n; r++) {
    const i = r % n;
    // whole number of waves per lap, so the pattern closes at the start line
    const p = i / n * Math.PI * 2, patchy = 1 + 0.12 * Math.sin(p * 61) + 0.08 * Math.sin(p * 143 + 1);
    const strength = (0.2 + 0.4 * load[i]) * patchy;
    for (let j = 0; j < M; j++) {
      const d = Math.max(-edge, Math.min(edge, T.race[i] + profile[j][0])), v = r * M + j;
      pos[v * 3] = T.x[i] + T.tz[i] * d; pos[v * 3 + 1] = 0.004; pos[v * 3 + 2] = T.z[i] - T.tx[i] * d;
      col[v * 4 + 3] = profile[j][1] * strength;
      if (r < n && j < M - 1) idx.push(v, v + M, v + 1, v + 1, v + M, v + M + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 4));
  g.setIndex(idx);
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({
    vertexColors: true, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  }));
  m.matrixAutoUpdate = false;
  return m;
}

// trees scattered outside the barriers (instanced)
export function scatterTrees(propsGltf, trackData, count) {
  const parts = {};
  propsGltf.scene.updateMatrixWorld(true);
  propsGltf.scene.traverse(o => { if (o.isMesh) parts[o.name] = o; });
  const kinds = [
    { prefix: 'tree_broad', w: 0.55 },
    { prefix: 'tree_pine', w: 0.45 },
  ];
  const group = new THREE.Group();
  const T = trackData, n = T.count;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < n; i++) { minX = Math.min(minX, T.x[i]); maxX = Math.max(maxX, T.x[i]); minZ = Math.min(minZ, T.z[i]); maxZ = Math.max(maxZ, T.z[i]); }
  const pad = 450;
  let seed = 4242; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const pts = [];
  let tries = 0;
  while (pts.length < count && tries < count * 30) {
    tries++;
    const x = minX - pad + rnd() * (maxX - minX + 2 * pad), z = minZ - pad + rnd() * (maxZ - minZ + 2 * pad);
    let best = Infinity, bi = 0;
    for (let i = 0; i < n; i += 4) { const dx = x - T.x[i], dz = z - T.z[i]; const d = dx * dx + dz * dz; if (d < best) { best = d; bi = i; } }
    const dist = Math.sqrt(best);
    const wall = Math.max(T.wallL[bi], T.wallR[bi]);
    if (dist < wall + 14) continue;
    // keep the main straight grandstand / pit area clear
    if (bi < 90 || bi > n - 90) { if (dist < wall + 55) continue; }
    // cluster: prefer some density bands
    if (rnd() > 0.35 + 0.65 * Math.abs(Math.sin(x * 0.006) * Math.cos(z * 0.005))) continue;
    pts.push([x, z, 0.75 + rnd() * 0.6, rnd() * Math.PI * 2, rnd()]);
  }
  for (const kind of kinds) {
    const meshes = Object.values(parts).filter(m => m.name.startsWith(kind.prefix));
    const byMat = new Map();
    for (const m of meshes) {
      const g = m.geometry.clone().applyMatrix4(m.matrixWorld);
      for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
      if (!byMat.has(m.material)) byMat.set(m.material, []);
      byMat.get(m.material).push(g);
    }
    const mine = pts.filter(p => (kind.prefix === 'tree_pine') === (p[4] < kind.w));
    for (const [mat, geos] of byMat) {
      const geo = mergeGeometries(geos);
      const im = new THREE.InstancedMesh(geo, mat, mine.length);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
      mine.forEach((t, i) => {
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), t[3]);
        s.setScalar(t[2] * (kind.prefix === 'tree_pine' ? 1.1 : 1));
        p.set(t[0], 0, t[1]);
        im.setMatrixAt(i, m4.compose(p, q, s));
      });
      im.castShadow = false; im.receiveShadow = false;
      group.add(im);
    }
  }
  return group;
}

// ---------------------------------------------------------------- cars
export function setCarLod(car, far) {
  const ud = car.userData;
  if (!ud.lod || ud.isLod === far) return;
  ud.isLod = far; ud.lod.visible = far;
  for (const o of ud.full) o.visible = !far;
}

export class CarFactory {
  constructor(gltf, tier, envMap) {
    this.tier = tier;
    this.envMap = envMap;
    const root = gltf.scene;
    root.updateMatrixWorld(true);
    this.wheels = {};
    this.staticByMat = new Map();
    this.flap = null;
    const clean = (g) => {
      for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
      if (!g.index) { const idx = []; for (let i = 0; i < g.attributes.position.count; i++) idx.push(i); g.setIndex(idx); }
      return g;
    };
    const wheelRoots = [];
    root.traverse(o => { if (/^wheel_(FL|FR|RL|RR)$/.test(o.name)) wheelRoots.push(o); });
    const inWheel = (o) => { for (let p = o; p; p = p.parent) if (wheelRoots.includes(p)) return p; return null; };
    root.traverse(o => {
      if (!o.isMesh) return;
      const w = inWheel(o);
      if (w) {
        // geometry expressed in the wheel's local frame
        const inv = new THREE.Matrix4().copy(w.matrixWorld).invert();
        const g = clean(o.geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld)));
        const W = (this.wheels[w.name] ||= { pos: new THREE.Vector3().setFromMatrixPosition(w.matrixWorld), parts: new Map() });
        if (!W.parts.has(o.material)) W.parts.set(o.material, []);
        W.parts.get(o.material).push(g);
        return;
      }
      if (o.name === 'RWFlap') {
        this.flap = { geo: clean(o.geometry.clone()), mat: o.material, pos: new THREE.Vector3().setFromMatrixPosition(o.matrixWorld) };
        return;
      }
      const g = clean(o.geometry.clone().applyMatrix4(o.matrixWorld));
      if (!this.staticByMat.has(o.material)) this.staticByMat.set(o.material, []);
      this.staticByMat.get(o.material).push(g);
    });
    this.staticGeo = new Map();
    for (const [m, gs] of this.staticByMat) this.staticGeo.set(m, mergeGeometries(gs));
    // far LOD: 3 draw calls per car (painted shell, dark parts, wheels)
    const paintG = [], darkG = [], wheelG = [];
    for (const [m, gs] of this.staticByMat) (['Paint', 'Accent', 'Helmet'].includes(m.name) ? paintG : darkG).push(...gs);
    if (this.flap) darkG.push(this.flap.geo.clone().translate(this.flap.pos.x, this.flap.pos.y, this.flap.pos.z));
    for (const W of Object.values(this.wheels)) for (const gs of W.parts.values()) for (const g of gs) wheelG.push(g.clone().translate(W.pos.x, W.pos.y, W.pos.z));
    this.lodGeo = { paint: mergeGeometries(paintG), dark: mergeGeometries(darkG), wheels: mergeGeometries(wheelG) };
    this.shadowGeo = mergeGeometries([this.lodGeo.paint, this.lodGeo.dark, this.lodGeo.wheels]);
    this.shadowMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
    this.lodDarkMat = new THREE.MeshStandardMaterial({ color: 0x151518, roughness: 0.5, metalness: 0.2 });
    this.lodTyreMat = new THREE.MeshStandardMaterial({ color: 0x0b0b0b, roughness: 0.9 });
    for (const W of Object.values(this.wheels)) {
      W.geo = new Map();
      for (const [m, gs] of W.parts) W.geo.set(m, mergeGeometries(gs));
    }
    if (!tier.physical) {
      // cheaper standard materials on low tier
      const conv = new Map();
      const toStd = (m) => {
        if (!m.isMeshPhysicalMaterial) return m;
        if (!conv.has(m)) conv.set(m, new THREE.MeshStandardMaterial({ name: m.name, color: m.color, roughness: m.roughness, metalness: m.metalness }));
        return conv.get(m);
      };
      this.staticGeo = new Map([...this.staticGeo].map(([m, g]) => [toStd(m), g]));
      for (const W of Object.values(this.wheels)) W.geo = new Map([...W.geo].map(([m, g]) => [toStd(m), g]));
      if (this.flap) this.flap.mat = toStd(this.flap.mat);
    }
  }

  create(livery, { ghost = false } = {}) {
    const car = new THREE.Group();
    const body = new THREE.Group();
    car.add(body);
    const matCache = new Map();
    const ghostMat = ghost ? new THREE.MeshStandardMaterial({ color: 0x7fd4ff, transparent: true, opacity: 0.28, depthWrite: false, roughness: 0.4, metalness: 0.2 }) : null;
    const mat = (m) => {
      if (ghost) return ghostMat;
      if (matCache.has(m)) return matCache.get(m);
      let out = m;
      if (m.name === 'Paint' || m.name === 'Accent' || m.name === 'Helmet' || m.name === 'TyreStripe') {
        out = m.clone();
        const c = m.name === 'Paint' ? livery.primary : m.name === 'Accent' ? livery.accent : m.name === 'Helmet' ? livery.helmet : (livery.compound || '#e10600');
        out.color.set(c);
        if (m.name === 'Paint' || m.name === 'Accent') {
          if ('clearcoat' in out) { out.clearcoat = 0.5; out.clearcoatRoughness = 0.06; }
          // three.js ignores envMapIntensity on materials lit by scene.environment, so paint needs its own
          // envMap. At full strength the sky reflection bleaches the team colours.
          out.envMap = this.envMap; out.envMapIntensity = 0.18;
        }
      }
      matCache.set(m, out);
      return out;
    };
    for (const [m, g] of this.staticGeo) {
      const mesh = new THREE.Mesh(g, mat(m));
      mesh.castShadow = !ghost; mesh.receiveShadow = !ghost;
      if (m.name === 'Helmet' || m.name === 'Visor') mesh.userData.driver = true;
      body.add(mesh);
    }
    const wheels = {};
    for (const [name, W] of Object.entries(this.wheels)) {
      const pivot = new THREE.Group(); pivot.position.copy(W.pos);
      const spin = new THREE.Group(); pivot.add(spin);
      for (const [m, g] of W.geo) {
        const mesh = new THREE.Mesh(g, mat(m)); mesh.castShadow = !ghost; spin.add(mesh);
      }
      car.add(pivot);
      wheels[name] = { pivot, spin };
    }
    let flap = null;
    if (this.flap) {
      flap = new THREE.Mesh(this.flap.geo, mat(this.flap.mat));
      flap.position.copy(this.flap.pos); flap.castShadow = !ghost;
      body.add(flap);
    }
    let lod = null;
    if (!ghost) {
      // single-draw shadow caster living only on the shadow layer
      const sp = new THREE.Mesh(this.shadowGeo, this.shadowMat);
      sp.castShadow = true; sp.layers.set(1);
      car.add(sp);
      lod = new THREE.Group(); lod.visible = false;
      const paintMat = [...matCache.values()].find(m => m.name === 'Paint') || this.lodDarkMat;
      lod.add(new THREE.Mesh(this.lodGeo.paint, paintMat), new THREE.Mesh(this.lodGeo.dark, this.lodDarkMat), new THREE.Mesh(this.lodGeo.wheels, this.lodTyreMat));
      car.add(lod);
    }
    const full = [body, ...Object.values(wheels).map(w => w.pivot)];
    car.userData = { body, wheels, flap, lod, full, isLod: false };
    return car;
  }
}

// contact shadow blob under each car (cheap grounding on low tier / far cars)
let blobTex = null;
export function makeBlob() {
  if (!blobTex) {
    const c = document.createElement('canvas'); c.width = c.height = 64;
    const x = c.getContext('2d'); const g = x.createRadialGradient(32, 32, 4, 32, 32, 32);
    g.addColorStop(0, 'rgba(0,0,0,0.55)'); g.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = g; x.fillRect(0, 0, 64, 64);
    blobTex = new THREE.CanvasTexture(c);
  }
  const m = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 6.2), new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false }));
  m.rotation.x = -Math.PI / 2; m.position.y = 0.02; m.renderOrder = 1;
  return m;
}
