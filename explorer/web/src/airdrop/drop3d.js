// The airdrop as a scene: a crate comes down under a parachute, small coins with parachutes of their own around it. When the terms are
// approved it lands, the parachute lets go, the lid opens and the coins come out.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const IVORY = 0xf3f7ee, TEAL = 0x0c5f5a, MINT = 0xa9e8cb, FOREST = 0x072e2b;
const GORES = 12, TOP = 3.3, WIDE = 1.75, FLOOR = -1.55;
const damp = (k, dt) => 1 - Math.exp(-k * dt), ease = (x) => 1 - (1 - x) ** 3, clamp = (x) => Math.min(1, Math.max(0, x));
const paint = (w, h, draw) => { const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; };

// cloth between the lines: every strip swells outwards, and its lower edge is drawn up a little
function canopyGeometry() {
  const pos = [], col = [], idx = [], U = 10, V = 18, a = new THREE.Color(IVORY), b = new THREE.Color(TEAL);
  for (let g = 0; g < GORES; g++) {
    const at = pos.length / 3, c = g % 2 ? b : a;
    for (let v = 0; v <= V; v++) for (let u = 0; u <= U; u++) {
      const t = 0.05 + (v / V) * 0.95, th = t * 1.42, puff = Math.sin((Math.PI * u) / U), ph = ((g + u / U) / GORES) * Math.PI * 2;
      const r = WIDE * Math.sin(th) * (1 + 0.065 * puff * t);
      pos.push(r * Math.cos(ph), TOP + 1.12 * Math.cos(th) + 0.05 * puff * t + 0.15 * puff * t ** 7, r * Math.sin(ph)); col.push(c.r, c.g, c.b);
    }
    for (let v = 0; v < V; v++) for (let u = 0; u < U; u++) { const i = at + v * (U + 1) + u; idx.push(i, i + 1, i + U + 1, i + 1, i + U + 2, i + U + 1); }
  }
  const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); geo.setIndex(idx); geo.computeVertexNormals();
  return geo;
}
function cordGeometry(ends, thick) {
  const up = new THREE.Vector3(0, 1, 0), y = TOP + 1.12 * Math.cos(1.42), r = WIDE * Math.sin(1.42);
  return mergeGeometries(Array.from({ length: GORES }, (_, g) => {
    const ph = (g / GORES) * Math.PI * 2, from = new THREE.Vector3(r * Math.cos(ph), y, r * Math.sin(ph)), to = ends(ph), d = to.clone().sub(from);
    const c = new THREE.CylinderGeometry(thick, thick, d.length(), 5, 1); c.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, d.clone().normalize())); const m = from.add(to).multiplyScalar(0.5); c.translate(m.x, m.y, m.z); return c;
  }));
}

export function createDrop(host, { base = '/' } = {}) {
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' }); } catch { return null; }
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, innerWidth < 700 ? 1.5 : 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.08; renderer.setClearColor(0, 0);
  host.appendChild(renderer.domElement);
  const scene = new THREE.Scene(), pmrem = new THREE.PMREMGenerator(renderer), room = pmrem.fromScene(new RoomEnvironment(renderer), 0.04).texture;
  scene.environment = room;
  const camera = new THREE.PerspectiveCamera(24, 1, 0.1, 100);
  const key = new THREE.DirectionalLight(0xffffff, 2); key.position.set(-5, 9, 6);
  const rim = new THREE.DirectionalLight(0x2bb39a, 1.6); rim.position.set(7, 1, -6);
  scene.add(key, rim);
  const trash = [room];
  const keep = (x) => { trash.push(x); return x; };
  const clay = (color, more) => keep(new THREE.MeshPhysicalMaterial({ color, roughness: 0.42, clearcoat: 0.55, clearcoatRoughness: 0.35, envMapIntensity: 0.6, ...more }));

  const cloth = keep(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, side: THREE.DoubleSide, envMapIntensity: 0.55, transparent: true }));
  const cord = keep(new THREE.MeshBasicMaterial({ color: 0xcfe3d6, transparent: true, opacity: 0.75 }));
  const canopy = keep(canopyGeometry());

  // the symbol, flat on the crate and on the coins
  const mark = (ground, file, size) => {
    const t = keep(paint(512, 512, (g) => { if (ground) { g.fillStyle = ground; g.fillRect(0, 0, 512, 512); } }));
    const img = new Image(); img.onload = () => { const g = t.image.getContext('2d'), w = 512 * size, h = (w * 264) / 392; g.drawImage(img, (512 - w) / 2, (512 - h) / 2, w, h); t.needsUpdate = true; still(); }; img.src = `${base}brand/logo/oys-bio-chain-symbol-${file}.svg`;
    return t;
  };

  // the ground it comes down to
  const ground = new THREE.Group(); ground.position.y = FLOOR; scene.add(ground);
  const plate = new THREE.Mesh(keep(new RoundedBoxGeometry(3, 0.2, 3, 4, 0.1)), clay(0x0a3833, { roughness: 0.62, clearcoat: 0.2, envMapIntensity: 0.3 })); plate.position.y = -0.1;
  const edge = new THREE.Mesh(keep(new RoundedBoxGeometry(3.14, 0.07, 3.14, 3, 0.035)), clay(0x5fbf9a, { envMapIntensity: 0.35 })); edge.position.y = -0.17;
  const soft = keep(paint(128, 128, (g) => { const r = g.createRadialGradient(64, 64, 0, 64, 64, 64); r.addColorStop(0, 'rgba(0,16,14,.85)'); r.addColorStop(1, 'rgba(0,16,14,0)'); g.fillStyle = r; g.fillRect(0, 0, 128, 128); }));
  const shadow = new THREE.Mesh(keep(new THREE.PlaneGeometry(2.9, 2.9)), keep(new THREE.MeshBasicMaterial({ map: soft, transparent: true, depthWrite: false }))); shadow.rotation.x = -Math.PI / 2; shadow.position.y = 0.006;
  ground.add(plate, edge, shadow);

  // the crate; its own zero is the middle of its floor
  const load = new THREE.Group(), crate = new THREE.Group(), lid = new THREE.Group(), chute = new THREE.Group(); scene.add(load); load.add(crate, chute); crate.add(lid);
  const S = 1.5, H = 1.02, ivory = clay(IVORY), teal = clay(TEAL), dark = clay(FOREST, { roughness: 0.8, clearcoat: 0 });
  const box = new THREE.Mesh(keep(new RoundedBoxGeometry(S, H, S, 4, 0.07)), ivory); box.position.y = H / 2;
  const hole = new THREE.Mesh(keep(new THREE.PlaneGeometry(S - 0.2, S - 0.2)), dark); hole.rotation.x = -Math.PI / 2; hole.position.y = H + 0.004;
  const top = new THREE.Mesh(keep(new RoundedBoxGeometry(S + 0.1, 0.24, S + 0.1, 4, 0.07)), teal); top.position.y = 0.12; lid.add(top); lid.position.y = H;
  const strap = keep(new RoundedBoxGeometry(0.15, H - 0.02, S + 0.035, 2, 0.015)), strapX = keep(new RoundedBoxGeometry(S + 0.035, H - 0.02, 0.15, 2, 0.015));
  for (const x of [-0.55, 0.55]) { const a = new THREE.Mesh(strap, teal), b = new THREE.Mesh(strapX, teal); a.position.set(x, H / 2, 0); b.position.set(0, H / 2, x); crate.add(a, b); }
  const face = keep(new THREE.MeshStandardMaterial({ map: mark('', 'on-light', 0.94), transparent: true, roughness: 0.5 })), sign = keep(new THREE.PlaneGeometry(0.8, 0.8));
  const front = new THREE.Mesh(sign, face), side = new THREE.Mesh(sign, face); front.position.set(0, H / 2, S / 2 + 0.006); side.position.set(S / 2 + 0.006, H / 2, 0); side.rotation.y = Math.PI / 2;
  crate.add(box, hole, front, side);
  const corner = (ph) => new THREE.Vector3(Math.sign(Math.cos(ph) || 1) * 0.68, H + 0.24, Math.sign(Math.sin(ph) || 1) * 0.68);
  chute.add(new THREE.Mesh(canopy, cloth), new THREE.Mesh(keep(cordGeometry((ph) => corner(ph + 0.01), 0.009)), cord));

  // coins
  const pts = [[0, -0.05], [0.25, -0.05], [0.285, -0.035], [0.3, 0], [0.285, 0.035], [0.25, 0.05], [0.235, 0.034], [0, 0.034]].map(([x, y]) => new THREE.Vector2(x, y));
  const coinGeo = keep(new THREE.LatheGeometry(pts, 40)), coinMat = clay(MINT, { metalness: 0.35, roughness: 0.3 });
  const discGeo = keep(new THREE.CircleGeometry(0.232, 40).rotateX(-Math.PI / 2)), discMat = keep(new THREE.MeshStandardMaterial({ map: mark('#d8f3e4', 'on-light', 0.72), roughness: 0.4 }));
  const N = 34, coins = new THREE.InstancedMesh(coinGeo, coinMat, N), discs = new THREE.InstancedMesh(discGeo, discMat, N), dummy = new THREE.Object3D(), lift = new THREE.Vector3(); coins.frustumCulled = discs.frustumCulled = false; coins.visible = discs.visible = false; scene.add(coins, discs);
  const rnd = ((s) => () => ((s = (s * 16807) % 2147483647) / 2147483647))(71);
  const fly = Array.from({ length: N }, () => { const a = rnd() * Math.PI * 2, out = 0.5 + rnd() * 1.9; return { x: Math.cos(a) * out, z: Math.sin(a) * out, up: 4.2 + rnd() * 3.4, late: rnd() * 0.28, rx: (rnd() - 0.5) * 11, rz: (rnd() - 0.5) * 11 }; });

  // the small ones around it: one coin for each
  const thin = keep(cordGeometry(() => new THREE.Vector3(0, 0.62, 0), 0.02)), small = [[-3.1, 1.3, -1.2, 0.28], [2, 1.9, -2.6, 0.25], [-3.6, 2.6, -3.4, 0.2], [2.5, -0.6, -1, 0.3], [-1.9, -1, 1.6, 0.27], [2.5, -1.9, 1.5, 0.24]].map(([x, y, z, k], i) => {
    const g = new THREE.Group(), c = new THREE.Group(), coin = new THREE.Mesh(coinGeo, coinMat), disc = new THREE.Mesh(discGeo, discMat); disc.position.y = 0.036; c.add(coin, disc); c.scale.setScalar(2.1); c.rotation.x = Math.PI / 2; c.position.y = 0.02;
    g.add(new THREE.Mesh(canopy, cloth), new THREE.Mesh(thin, cord), c); g.scale.setScalar(k); scene.add(g); return { g, c, x, y, z, i };
  });

  let t = 0, height = reduced ? 0 : 7, close = reduced ? 1 : 0, end = -1, done = null, px = 0, py = 0, rx = 0, ry = 0, raf = 0, shown = true, last = performance.now(), low = false, pull = 0;
  function put() {
    const e = end < 0 ? 0 : end, land = clamp(e / 0.5), fall = land * land, hover = 0.62;
    const y = FLOOR + hover * (1 - fall) + height + (1 - fall) * (reduced ? 0 : Math.sin(t * 1.1) * 0.07);
    load.position.y = y; const sway = (1 - fall) * (reduced ? 0.03 : Math.sin(t * 0.8) * 0.045); load.rotation.set(sway * 0.5, 0, sway);
    const hit = clamp((e - 0.5) / 0.22), squash = end >= 0 && hit < 1 ? Math.sin(hit * Math.PI) * 0.07 : 0; crate.scale.set(1 + squash, 1 - squash, 1 + squash);
    shadow.material.opacity = clamp(1 - (y - FLOOR) / 3) * 0.95; shadow.scale.setScalar(1.25 - 0.3 * clamp(1 - (y - FLOOR)));
    const free = clamp((e - 0.52) / 0.95); chute.position.set(free * free * 1.1, ease(free) * 3.4, -free * 0.8); chute.rotation.z = -free * 0.35; chute.visible = free < 1; cloth.opacity = cord.opacity = 1; if (free) { chute.scale.set(1 - free * 0.25, 1 + free * 0.1, 1 - free * 0.25); }
    const off = clamp((e - 0.66) / 0.62); lid.position.set(-ease(off) * 1.5, H + Math.sin(off * Math.PI * 0.8) * 1.5, -ease(off) * 0.9); lid.rotation.set(-off * 1.1, 0, off * 1.9);
    coins.visible = discs.visible = e > 0.66;
    if (coins.visible) {
      fly.forEach((c, i) => { const s = Math.max(0, e - 0.68 - c.late), cy = Math.max(0.05, H - 0.25 + c.up * s - 5.2 * s * s); const rest = cy <= 0.05 && s > 0.3; dummy.position.set(c.x * s, FLOOR + cy, c.z * s); dummy.rotation.set(rest ? 0 : c.rx * s, 0, rest ? 0 : c.rz * s); dummy.updateMatrix(); coins.setMatrixAt(i, dummy.matrix); lift.set(0, 0.036, 0).applyQuaternion(dummy.quaternion); dummy.position.add(lift); dummy.updateMatrix(); discs.setMatrixAt(i, dummy.matrix); });
      coins.instanceMatrix.needsUpdate = discs.instanceMatrix.needsUpdate = true;
    }
    for (const s of small) { const w = reduced ? 0 : Math.sin(t * 0.7 + s.i * 1.7); s.g.position.set(s.x + w * 0.08, s.y + height * (0.7 + s.i * 0.12) + (reduced ? 0 : Math.sin(t * 0.9 + s.i) * 0.1), s.z); s.g.rotation.z = w * 0.09; s.c.rotation.z = (reduced ? 0.5 : t * 0.5) + s.i; }
  }
  // free: the part of the picture that no text covers, as shares of width and height
  function view() {
    const w = Math.max(1, host.clientWidth), h = Math.max(1, host.clientHeight), tall = w < 900, room2 = tall ? { x: 0.5, y: low ? 0.135 : 0.3, h: low ? 0.25 : 0.52, w: 1 } : { x: 0.72, y: 0.5, h: 0.94, w: 0.54 };
    camera.aspect = w / h; const want = Math.max(7 / room2.h, 4.9 / (room2.w * camera.aspect)), dist = want / (2 * Math.tan(THREE.MathUtils.degToRad(12)));
    pull = pull && !reduced ? pull + (dist - pull) * 0.12 : dist;
    const mid = new THREE.Vector3(0, 0.92, 0); camera.position.set(0.66, 0.4, 0.86).normalize().multiplyScalar(pull).add(mid); camera.lookAt(mid);
    camera.setViewOffset(w, h, (0.5 - room2.x) * w, (0.5 - room2.y) * h, w, h);
  }
  const size = () => { renderer.setSize(Math.max(1, host.clientWidth), Math.max(1, host.clientHeight), false); view(); };
  function still() { if (reduced) { put(); view(); renderer.render(scene, camera); } }
  function loop(now = performance.now()) {
    cancelAnimationFrame(raf); if (!shown || document.hidden) return;
    const dt = Math.min(0.05, (now - last) / 1000); last = now; t += dt;
    height += (0 - height) * damp(1.9, dt); close += (1 - close) * damp(2, dt);
    if (end >= 0) { end += dt; if (end > 1.75 && done) { done(); done = null; } }
    rx += (px - rx) * damp(4, dt); ry += (py - ry) * damp(4, dt); scene.rotation.y = rx * 0.16; scene.rotation.x = ry * 0.04;
    put(); view(); renderer.render(scene, camera); raf = requestAnimationFrame(loop);
  }
  const wake = () => { if (!document.hidden && !reduced) { last = performance.now(); loop(); } };
  const move = (e) => { if (e.pointerType === 'touch') return; px = (e.clientX / innerWidth) * 2 - 1; py = (e.clientY / innerHeight) * 2 - 1; };
  const ro = new ResizeObserver(() => { size(); still(); }); ro.observe(host); size();
  document.addEventListener('visibilitychange', wake); addEventListener('pointermove', move, { passive: true });
  if (reduced) still(); else loop();
  return {
    /** the terms take more room on a phone than the first words */
    terms(on) { low = on; still(); },
    /** lands and opens; resolves when the site can come */
    open() { return reduced || document.hidden ? Promise.resolve() : new Promise((r) => { height = Math.min(height, 0.3); end = 0; done = r; setTimeout(r, 2600); }); },
    dispose() {
      shown = false; cancelAnimationFrame(raf); ro.disconnect(); document.removeEventListener('visibilitychange', wake); removeEventListener('pointermove', move);
      coins.dispose(); discs.dispose(); trash.forEach((x) => x.dispose()); pmrem.dispose(); renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove();
    },
  };
}
