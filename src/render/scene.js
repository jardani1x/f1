// Renderer, sky + image-based lighting, sun shadows, fog, post-processing and adaptive quality.
import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

export const TIERS = [
  { name: 'LOW', pr: 1.25, shadow: 0, bloom: false, trees: 250, tex: 256, aniso: 2, physical: false },
  { name: 'MEDIUM', pr: 1.6, shadow: 1024, bloom: false, trees: 500, tex: 512, aniso: 4, physical: true },
  { name: 'HIGH', pr: 1.75, shadow: 2048, bloom: false, trees: 900, tex: 512, aniso: 8, physical: true },
  { name: 'ULTRA', pr: 2.0, shadow: 2048, bloom: true, trees: 1500, tex: 1024, aniso: 16, physical: true },
];

export function detectTier() {
  const ua = navigator.userAgent;
  const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(ua));
  const cores = navigator.hardwareConcurrency || 4;
  const mem = navigator.deviceMemory || 4;
  if (!mobile) return cores >= 8 ? 3 : 2;
  // iOS reports neither memory nor real core count: modern iPhones/iPads handle MEDIUM well
  if (/iPhone|iPad|iPod|Macintosh/.test(ua)) return 1;
  if (mem >= 6 && cores >= 8) return 2;
  if (mem <= 2) return 0;
  return 1;
}

export class View {
  constructor(canvas, tierIndex) {
    this.canvas = canvas;
    this.tierIndex = tierIndex;
    this.tier = TIERS[tierIndex];
    const r = new THREE.WebGLRenderer({ canvas, antialias: tierIndex >= 1, powerPreference: 'high-performance', stencil: false });
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 0.5;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    this.renderer = r;
    this.maxAniso = r.capabilities.getMaxAnisotropy();
    this.dynScale = 1;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(62, 16 / 9, 0.08, 9000);

    // sky
    this.sky = new Sky();
    this.sky.scale.setScalar(8000);
    const u = this.sky.material.uniforms;
    u.turbidity.value = 3.2; u.rayleigh.value = 1.1; u.mieCoefficient.value = 0.004; u.mieDirectionalG.value = 0.86;
    this.sunDir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - 38), THREE.MathUtils.degToRad(215));
    u.sunPosition.value.copy(this.sunDir);
    this.scene.add(this.sky);

    // image based lighting from the sky
    const pm = new THREE.PMREMGenerator(r);
    const envScene = new THREE.Scene();
    const sky2 = new Sky(); sky2.scale.setScalar(1000);
    Object.assign(sky2.material.uniforms.turbidity, { value: 3.2 });
    sky2.material.uniforms.rayleigh.value = 1.1; sky2.material.uniforms.mieCoefficient.value = 0.004;
    sky2.material.uniforms.mieDirectionalG.value = 0.86; sky2.material.uniforms.sunPosition.value.copy(this.sunDir);
    envScene.add(sky2);
    const ground = new THREE.Mesh(new THREE.CircleGeometry(900, 16), new THREE.MeshBasicMaterial({ color: 0x2c3a22 }));
    ground.rotation.x = -Math.PI / 2; ground.position.y = -5; envScene.add(ground);
    this.envRT = pm.fromScene(envScene, 0.02);
    this.scene.environment = this.envRT.texture;
    this.scene.environmentIntensity = 0.55;
    pm.dispose();

    this.scene.fog = new THREE.Fog(0xa9bed3, 1400, 7500);

    // sun
    this.sun = new THREE.DirectionalLight(0xfff1dd, 4.2);
    this.sun.position.copy(this.sunDir).multiplyScalar(200);
    this.scene.add(this.sun, this.sun.target);
    this.hemi = new THREE.HemisphereLight(0xcfe3ff, 0x3b4a2a, 0.25);
    this.scene.add(this.hemi);
    this.applyShadowTier();

    this.composer = null;
    this.setupPost();
    this.resize();
    window.addEventListener('resize', () => this.resize());

    // frame time tracking for adaptive resolution
    this.ftAvg = 16.7; this.adaptTimer = 0; this.autoQuality = true;
  }

  applyShadowTier() {
    const s = this.tier.shadow;
    this.sun.castShadow = s > 0;
    if (s > 0) {
      this.sun.shadow.mapSize.set(s, s);
      const cam = this.sun.shadow.camera;
      const ext = 34;
      cam.left = -ext; cam.right = ext; cam.top = ext; cam.bottom = -ext; cam.near = 10; cam.far = 420;
      cam.updateProjectionMatrix();
      // shadow pass renders only layer 1 (simplified casters), main camera renders layer 0
      cam.layers.set(1);
      this.sun.shadow.bias = -0.0004;
      this.sun.shadow.normalBias = 0.03;
      if (this.sun.shadow.map) { this.sun.shadow.map.dispose(); this.sun.shadow.map = null; }
    }
  }

  setupPost() {
    if (this.tier.bloom) {
      this.composer = new EffectComposer(this.renderer);
      this.composer.addPass(new RenderPass(this.scene, this.camera));
      this.bloom = new UnrealBloomPass(new THREE.Vector2(512, 512), 0.12, 0.35, 6.0);
      this.composer.addPass(this.bloom);
      this.composer.addPass(new OutputPass());
    } else this.composer = null;
  }

  // dynamic scaling never drops below 1 CSS pixel per pixel: below that the image turns to blocks
  pixelRatio() {
    const dpr = window.devicePixelRatio || 1, base = Math.min(dpr, this.tier.pr);
    return Math.max(Math.min(dpr, 1), base * this.dynScale);
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setPixelRatio(this.pixelRatio());
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (this.composer) { this.composer.setPixelRatio(this.pixelRatio()); this.composer.setSize(w, h); }
  }

  followSun(x, z) {
    this.sun.target.position.set(x, 0, z);
    this.sun.position.set(x + this.sunDir.x * 200, this.sunDir.y * 200, z + this.sunDir.z * 200);
  }

  // adapt resolution to keep frame time near budget (reacts to thermal throttling too)
  adapt(dtMs) {
    this.ftAvg = this.ftAvg * 0.95 + dtMs * 0.05;
    if (!this.autoQuality) return;
    this.adaptTimer += dtMs;
    if (this.adaptTimer < 1500) return;
    this.adaptTimer = 0;
    const prev = this.dynScale;
    if (this.ftAvg > 19.5 && this.dynScale > 0.6) this.dynScale = Math.max(0.6, this.dynScale - 0.06);
    else if (this.ftAvg < 14.5 && this.dynScale < 1) this.dynScale = Math.min(1, this.dynScale + 0.05);
    if (prev !== this.dynScale) this.resize();
  }

  render() {
    if (this.composer) this.composer.render(); else this.renderer.render(this.scene, this.camera);
  }
}
