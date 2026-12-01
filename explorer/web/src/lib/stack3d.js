// The app host hero: the five OysBio apps as five rounded layers stacked on a key plate (the wallet).
// Locked, the layers sit closed on a dim plate; once a wallet connects the plate lights up and the
// stack opens into five layers. Hovering an app lifts its layer out in lime. Labels are HTML,
// positioned every frame from the 3D anchors so they stay crisp and selectable.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

const W = 2.6;
const H = 0.3;
const MINT = new THREE.Color(0xeaf0e3);
const LIME = new THREE.Color(0xb9f055);
const damp = (k, dt) => 1 - Math.exp(-k * dt);

function glowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  const r = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  r.addColorStop(0, 'rgba(196,250,49,1)');
  r.addColorStop(0.35, 'rgba(196,250,49,0.42)');
  r.addColorStop(1, 'rgba(196,250,49,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 256, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function createStack(host, { count = 5, onLabels } = {}) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  } catch {
    return null;
  }
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, window.innerWidth < 700 ? 1.5 : 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.02;
  renderer.setClearColor(0x000000, 0);
  renderer.domElement.setAttribute('aria-hidden', 'true');
  host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(renderer), 0.04).texture;
  const camera = new THREE.PerspectiveCamera(20, 1, 0.1, 100);
  const viewDir = new THREE.Vector3(1, 0.86, 1).normalize();
  const right = new THREE.Vector3(1, 0, -1).normalize();
  const key = new THREE.DirectionalLight(0xffffff, 2.1);
  key.position.set(-5, 10, 4);
  const rim = new THREE.DirectionalLight(0x2bb39a, 1.1);
  rim.position.set(7, 2, -6);
  const fill = new THREE.PointLight(0xb9f055, 0, 9, 1.6);
  fill.position.set(0, 0.6, 0);
  scene.add(key, rim, fill, new THREE.AmbientLight(0xffffff, 0.06));

  const root = new THREE.Group();
  scene.add(root);

  // The key plate (the wallet): a dark plate on a lime rim that lights up, and its glow.
  const plateGeo = new RoundedBoxGeometry(W + 0.7, 0.14, W + 0.7, 3, 0.07);
  const plateMat = new THREE.MeshStandardMaterial({ color: 0x12211d, roughness: 0.5, metalness: 0.2, emissive: LIME, emissiveIntensity: 0 });
  const plate = new THREE.Mesh(plateGeo, plateMat);
  root.add(plate);
  const rimGeo = new RoundedBoxGeometry(W + 0.92, 0.08, W + 0.92, 3, 0.04);
  const rimMat = new THREE.MeshStandardMaterial({ color: 0x1b2a10, roughness: 0.4, emissive: LIME, emissiveIntensity: 0.3 });
  const plateRim = new THREE.Mesh(rimGeo, rimMat);
  plateRim.position.y = -0.05;
  root.add(plateRim);
  const glowTex = glowTexture();
  const glowMat = new THREE.MeshBasicMaterial({ map: glowTex, transparent: true, opacity: 0.18, blending: THREE.AdditiveBlending, depthWrite: false });
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(10, 10), glowMat);
  glow.rotation.x = -Math.PI / 2;
  glow.position.y = -0.08;
  root.add(glow);

  // The five app layers, bottom to top.
  const slabGeo = new RoundedBoxGeometry(W, H, W, 4, 0.13);
  const slabs = [];
  for (let i = 0; i < count; i++) {
    const mat = new THREE.MeshPhysicalMaterial({ color: MINT.clone(), roughness: 0.42, clearcoat: 0.6, clearcoatRoughness: 0.3, envMapIntensity: 0.55, emissive: LIME, emissiveIntensity: 0 });
    const mesh = new THREE.Mesh(slabGeo, mat);
    mesh.position.y = 6 + i * 0.6;
    root.add(mesh);
    slabs.push({ mesh, mat, y: 6 + i * 0.6, vy: 0, slide: 0, tint: 0, delay: i * 0.08 });
  }

  // Light between the layers: thin lime seams and a soft halo at each gap, visible once the stack opens.
  const seamGeo = new RoundedBoxGeometry(W - 0.42, 0.03, W - 0.42, 2, 0.012);
  const seamMat = new THREE.MeshBasicMaterial({ color: LIME, transparent: true, opacity: 0 });
  const haloMat = new THREE.MeshBasicMaterial({ map: glowTex, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
  const haloGeo = new THREE.PlaneGeometry(W + 1.6, W + 1.6);
  const seams = [];
  for (let i = 0; i < count - 1; i++) {
    const seam = new THREE.Mesh(seamGeo, seamMat);
    const halo = new THREE.Mesh(haloGeo, haloMat);
    halo.rotation.x = -Math.PI / 2;
    root.add(seam, halo);
    seams.push({ seam, halo });
  }

  const state = { open: false, active: -1, shift: 0 };
  let openness = 0; // 0 closed, 1 open
  let pointerX = 0;
  let pointerY = 0;
  let rotY = 0;
  let rotX = 0;
  let t = 0;
  let intro = reduced ? 1 : 0;

  const gapFor = (o) => 0.05 + o * 0.32;
  const slabY = (i, o) => 0.07 + H / 2 + 0.06 + i * (H + gapFor(o));
  if (reduced) slabs.forEach((s, i) => (s.y = slabY(i, 0)));

  let width = 1;
  let height = 1;
  const target = new THREE.Vector3();
  // The camera follows the stack as it opens; the stage's bottom is cropped by the page, so the stack
  // sits a little above the middle.
  function aim() {
    const extra = Math.max(0, count - 5) * 1.4;
    const dist = (camera.aspect < 0.9 ? 20 : camera.aspect < 1.4 ? 18.5 : 16.5) + extra;
    const visH = 2 * dist * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    // Aim at the middle of the stack, closed or open, whatever the number of layers.
    const mid = (o) => (slabY(count - 1, o) + H / 2) / 2;
    target.set(0, mid(0) + (mid(1) - mid(0)) * openness - 0.3, 0);
    target.addScaledVector(right, state.shift * visH * camera.aspect);
    target.y -= visH * 0.05;
    camera.position.copy(target).addScaledVector(viewDir, dist);
    camera.lookAt(target);
  }
  function layout() {
    const r = host.getBoundingClientRect();
    width = Math.max(1, r.width);
    height = Math.max(1, r.height);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    aim();
  }

  const anchor = new THREE.Vector3();
  const labels = new Array(count).fill(null).map(() => ({ x: 0, y: 0 }));
  function placeLabels() {
    if (!onLabels) return;
    root.updateMatrixWorld();
    for (let i = 0; i < count; i++) {
      const s = slabs[i];
      // The left corner of the layer on screen.
      anchor.set(-W / 2, 0, W / 2).applyMatrix4(s.mesh.matrixWorld).project(camera);
      labels[i].x = ((anchor.x + 1) / 2) * width;
      labels[i].y = ((1 - anchor.y) / 2) * height;
    }
    onLabels(labels);
  }

  function step(dt) {
    t += dt;
    intro = Math.min(1, intro + dt / 1.1);
    openness += ((state.open ? 1 : 0) - openness) * damp(reduced ? 1000 : 4.2, dt);
    for (let i = 0; i < count; i++) {
      const s = slabs[i];
      const goal = slabY(i, openness);
      if (!reduced && t < s.delay) continue;
      // Spring toward the goal (the drop-in at load and the opening).
      const k = 90;
      const c = 15;
      s.vy += (goal - s.y) * k * dt - s.vy * c * dt;
      s.y += s.vy * dt;
      if (reduced) s.y = goal;
      const on = state.active === i ? 1 : 0;
      s.slide += (on - s.slide) * damp(reduced ? 1000 : 9, dt);
      s.tint += (on - s.tint) * damp(reduced ? 1000 : 8, dt);
      const bob = reduced ? 0 : Math.sin(t * 1.1 + i * 0.7) * 0.025 * openness;
      s.mesh.position.set(-0.42 * s.slide, s.y + bob, 0.42 * s.slide);
      s.mat.color.copy(MINT).lerp(LIME, s.tint);
      s.mat.emissiveIntensity = 0.05 * openness + 0.22 * s.tint;
    }
    for (let i = 0; i < seams.length; i++) {
      const y = (slabs[i].mesh.position.y + slabs[i + 1].mesh.position.y) / 2;
      seams[i].seam.position.y = y;
      seams[i].halo.position.y = y;
      seams[i].seam.visible = seams[i].halo.visible = openness > 0.02;
    }
    seamMat.opacity = 0.88 * openness;
    haloMat.opacity = 0.32 * openness;
    plateMat.emissiveIntensity = 0.35 * openness;
    rimMat.emissiveIntensity = 0.3 + 1.1 * openness;
    glowMat.opacity = 0.12 + 0.6 * openness;
    aim();
    fill.intensity = 2.2 * openness;
    rotY += (pointerX * 0.16 - rotY) * damp(reduced ? 1000 : 3, dt);
    rotX += (pointerY * 0.05 - rotX) * damp(reduced ? 1000 : 3, dt);
    root.rotation.y = rotY + (reduced ? 0 : Math.sin(t * 0.25) * 0.05);
    root.rotation.x = rotX;
    root.position.y = reduced ? 0 : Math.sin(t * 0.6) * 0.05;
    root.scale.setScalar(0.92 + 0.08 * (reduced ? 1 : 1 - Math.pow(1 - intro, 3)));
  }

  let raf = 0;
  let visible = true;
  let last = performance.now();
  function frame(now = performance.now()) {
    cancelAnimationFrame(raf);
    if (!visible || document.hidden) return;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    step(dt);
    renderer.render(scene, camera);
    placeLabels();
    raf = requestAnimationFrame(frame);
  }
  function still() {
    // Reduced motion: settle every value, then draw one frame.
    for (let i = 0; i < 4; i++) step(0.05);
    renderer.render(scene, camera);
    placeLabels();
  }
  const kick = () => {
    if (reduced) still();
    else {
      last = performance.now();
      frame();
    }
  };

  const ro = new ResizeObserver(() => {
    layout();
    if (reduced) still();
  });
  ro.observe(host);
  const io = new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    if (visible) kick();
  });
  io.observe(host);
  const onVis = () => !document.hidden && kick();
  document.addEventListener('visibilitychange', onVis);
  const onMove = (e) => {
    pointerX = (e.clientX / window.innerWidth) * 2 - 1;
    pointerY = (e.clientY / window.innerHeight) * 2 - 1;
  };
  if (!reduced) window.addEventListener('pointermove', onMove, { passive: true });
  layout();
  kick();

  return {
    set(next) {
      Object.assign(state, next);
      if ('shift' in next) layout();
      if (reduced) still();
    },
    dispose() {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pointermove', onMove);
      slabGeo.dispose();
      plateGeo.dispose();
      rimGeo.dispose();
      rimMat.dispose();
      seamGeo.dispose();
      seamMat.dispose();
      haloGeo.dispose();
      haloMat.dispose();
      glow.geometry.dispose();
      glowTex.dispose();
      glowMat.dispose();
      plateMat.dispose();
      slabs.forEach((s) => s.mat.dispose());
      scene.environment.dispose();
      pmrem.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
