import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

const SPACING = 2.3;
const MAX_BLOCKS = 16;
const easeOut = (x) => 1 - Math.pow(1 - x, 3);
const easeOutBack = (x) => 1 + 2.2 * Math.pow(x - 1, 3) + 1.2 * Math.pow(x - 1, 2);

function labelTexture(text, sub) {
  const c = document.createElement('canvas');
  c.width = 320;
  c.height = 96;
  const g = c.getContext('2d');
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = '600 34px "Host Grotesk", system-ui, sans-serif';
  g.fillStyle = 'rgba(242,252,240,0.96)';
  g.fillText(text, 160, 34);
  g.font = '400 21px "IBM Plex Mono", ui-monospace, monospace';
  g.fillStyle = 'rgba(196,250,49,0.8)';
  g.fillText(sub, 160, 72);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

export function createHero(container) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  } catch {
    return null;
  }
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.95;
  renderer.setClearColor(0x000000, 0);
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(renderer), 0.04).texture;
  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 120);
  const camBase = new THREE.Vector3(3.2, 3.2, 13);
  const lookAt = new THREE.Vector3(1.6, 0, 0);
  let newestX = 4.4;
  const key = new THREE.DirectionalLight(0xffffff, 1.5);
  key.position.set(-5, 8, 7);
  scene.add(key, new THREE.AmbientLight(0xffffff, 0.12));

  const blockGeo = new RoundedBoxGeometry(1.25, 1.25, 1.25, 4, 0.18);
  const txGeo = new RoundedBoxGeometry(0.24, 0.24, 0.24, 2, 0.05);
  const linkGeo = new RoundedBoxGeometry(1, 0.16, 0.16, 2, 0.05);
  const blockMat = new THREE.MeshPhysicalMaterial({ color: 0xf3f7ee, roughness: 0.42, clearcoat: 0.6, clearcoatRoughness: 0.3 });
  const newMat = new THREE.MeshPhysicalMaterial({ color: 0xb9f055, roughness: 0.4, clearcoat: 0.6, clearcoatRoughness: 0.3 });
  const txMat = new THREE.MeshPhysicalMaterial({ color: 0x1f9c88, roughness: 0.36, clearcoat: 0.5 });
  const linkMat = new THREE.MeshStandardMaterial({ color: 0xb4d3c6, roughness: 0.5 });

  const chain = new THREE.Group();
  scene.add(chain);
  const items = [];
  let seq = 0;
  let lastNumber = -1;
  let targetX = 0;

  const posFor = (s) => new THREE.Vector3(s * SPACING, Math.sin(s * 0.5) * 0.35, Math.cos(s * 0.5) * 0.5);
  const updateTarget = () => {
    if (items.length) targetX = -(items[items.length - 1].seq * SPACING) + newestX;
  };

  function removeItem(it) {
    chain.remove(it.group);
    if (it.link) chain.remove(it.link);
    it.labelTex.dispose();
    it.label.material.dispose();
  }

  function makeBlock(b, animate) {
    const s = seq++;
    const p = posFor(s);
    const g = new THREE.Group();
    g.position.copy(p);
    const body = new THREE.Mesh(blockGeo, blockMat);
    g.add(body);
    const count = Math.min(b.txCount, 12);
    for (let i = 0; i < count; i++) {
      const c = new THREE.Mesh(txGeo, txMat);
      c.position.set(((i % 4) - 1.5) * 0.28, 0.75, (Math.floor(i / 4) - 1) * 0.28);
      g.add(c);
    }
    const labelTex = labelTexture('#' + b.number.toLocaleString('en-US'), b.txCount === 1 ? '1 txn' : `${b.txCount} txns`);
    const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: labelTex, transparent: true, depthWrite: false }));
    label.scale.set(1.9, 0.57, 1);
    label.position.y = -1.25;
    g.add(label);
    chain.add(g);

    const prev = items[items.length - 1];
    let link = null;
    if (prev) {
      const from = posFor(prev.seq);
      link = new THREE.Mesh(linkGeo, linkMat);
      link.position.lerpVectors(from, p, 0.5);
      link.scale.x = from.distanceTo(p) - 1.25;
      link.lookAt(p);
      link.rotateY(Math.PI / 2);
      chain.add(link);
    }
    const it = { seq: s, number: b.number, group: g, body, label, labelTex, link, to: p, born: animate ? performance.now() : -1 };
    if (animate) {
      g.scale.setScalar(0.001);
      g.position.y = p.y + 2.4;
    }
    items.push(it);
    lastNumber = b.number;
    while (items.length > MAX_BLOCKS) removeItem(items.shift());
    if (items[0] && items[0].link) {
      chain.remove(items[0].link);
      items[0].link = null;
    }
    items.forEach((x, i) => (x.body.material = i === items.length - 1 ? newMat : blockMat));
    updateTarget();
  }

  let raf = 0;
  let running = false;
  let inView = true;
  let mx = 0, my = 0, cx = 0, cy = 0;
  const t0 = performance.now();

  function render(now = performance.now()) {
    const t = (now - t0) / 1000;
    chain.position.x += (targetX - chain.position.x) * (reduce ? 1 : 0.06);
    for (const it of items) {
      if (it.born >= 0) {
        const k = Math.min(1, (now - it.born) / 900);
        it.group.scale.setScalar(Math.max(0.001, easeOutBack(k)));
        it.group.position.y = it.to.y + 2.4 * (1 - easeOut(k));
        if (k >= 1) it.born = -1;
      }
      it.group.rotation.y = Math.sin(t * 0.35 + it.seq) * 0.18;
    }
    cx += (mx - cx) * 0.04;
    cy += (my - cy) * 0.04;
    camera.position.set(camBase.x + cx * 1.0, camBase.y - cy * 0.6, camBase.z);
    camera.lookAt(lookAt);
    renderer.render(scene, camera);
  }

  function loop(now) {
    raf = requestAnimationFrame(loop);
    render(now);
  }
  function start() {
    if (running || reduce || !inView || document.hidden) return;
    running = true;
    raf = requestAnimationFrame(loop);
  }
  function stop() {
    running = false;
    cancelAnimationFrame(raf);
  }

  function resize() {
    const w = container.clientWidth;
    const h = container.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    const narrow = w < 760;
    const strip = narrow && h < 320;
    if (strip) {
      camBase.set(1.0, 2.1, 8.2);
      lookAt.set(0.5, -0.25, 0);
      newestX = 2.5;
    } else {
      camBase.set(narrow ? 1.4 : 3.2, narrow ? 3.4 : 3.6, narrow ? 18 : 16);
      lookAt.set(narrow ? 0.6 : 1.2, narrow ? -0.8 : 0.2, 0);
      newestX = narrow ? 2.4 : 7.2;
    }
    updateTarget();
    camera.updateProjectionMatrix();
    if (!running) render();
  }

  const onPointer = (e) => {
    mx = (e.clientX / window.innerWidth - 0.5) * 2;
    my = (e.clientY / window.innerHeight - 0.5) * 2;
  };
  const onVisibility = () => (document.hidden ? stop() : start());
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  const io = new IntersectionObserver(([e]) => {
    inView = e.isIntersecting;
    if (inView) start();
    else stop();
  });
  io.observe(container);
  window.addEventListener('pointermove', onPointer, { passive: true });
  document.addEventListener('visibilitychange', onVisibility);
  resize();

  return {
    setBlocks(list) {
      for (const b of [...list].sort((a, z) => a.number - z.number)) if (b.number > lastNumber) makeBlock(b, false);
      chain.position.x = targetX;
      render();
      start();
    },
    addBlock(b) {
      if (b.number <= lastNumber) return;
      makeBlock(b, !reduce);
      if (!running) render();
    },
    destroy() {
      stop();
      ro.disconnect();
      io.disconnect();
      window.removeEventListener('pointermove', onPointer);
      document.removeEventListener('visibilitychange', onVisibility);
      while (items.length) removeItem(items.shift());
      [blockGeo, txGeo, linkGeo].forEach((g) => g.dispose());
      [blockMat, newMat, txMat, linkMat].forEach((m) => m.dispose());
      pmrem.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
