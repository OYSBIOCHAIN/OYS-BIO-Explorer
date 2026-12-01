// The ledger field: the hero background of oys.bio, the explorer and app.oys.bio.
// One wide sheet of matte stone, divided into blocks by fine joints, rolls in long slow swells and recedes into the
// page's own color. When a block is sealed on mainnet (pulse(), called from the live block stream), a ring of light
// runs out across the sheet from the newest block's place. Everything moves on the GPU: one plane, one draw call, no
// per-block work on the CPU.
// Same file in website/src/scene/field.js and explorer/web/src/lib/field3d.js.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

const VARIANTS = {
  // dark forest (oys.bio, the explorer, app.oys.bio at night): deep green stone, lime light on the ring
  forest: {
    fog: '#0a4743', fogDensity: 0.017,
    base: '#0b3d38', top: '#1e6e63', joint: 0.5, tone: 0.14, wave: '#b9f055',
    key: ['#effae6', 2.4], rim: ['#8fdcc8', 0.5], hemi: ['#cfeee3', '#021210', 0.34], env: 0.32, exposure: 1.0,
    pool: ['#e4f8c0', 3, 14], emit: 1.1, rough: 0.85,
  },
  // ivory (app.oys.bio by day): pale ceramic, the ring tints toward lime
  ivory: {
    fog: '#eef3e8', fogDensity: 0.015,
    base: '#d6e0cd', top: '#f6f9f2', joint: 0.38, tone: 0.06, wave: '#86cc45',
    key: ['#fffdf6', 2.8], rim: ['#cfe7dc', 0.5], hemi: ['#ffffff', '#93ab8e', 0.45], env: 0.45, exposure: 1.0,
    pool: ['#f4ffe0', 2, 6], emit: 0.45, rough: 0.85,
  },
};
// the page's theme: data-theme on <html>, else the system setting
const darkTheme = () => {
  const t = document.documentElement.getAttribute('data-theme');
  return t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
};

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const PULSES = 4;

// the swell, shared by the vertex shader (shape) and its normal
const SWELL = [
  'float fieldSwell(vec2 p, float t) {',
  '  return 0.55 * sin(0.2 * p.x + 0.07 * t) * cos(0.16 * p.y - 0.05 * t)',
  '    + 0.25 * sin(0.3 * (0.8 * p.x - 0.6 * p.y) + 0.11 * t);',
  '}',
  'float fieldHash(vec2 c) { return fract(sin(dot(c, vec2(127.1, 311.7))) * 43758.5453); }',
].join('\n');

// a WebGL context that the browser would not have to fake in software
function hardwareGL() {
  try {
    const c = document.createElement('canvas');
    const o = { failIfMajorPerformanceCaveat: true };
    const gl = c.getContext('webgl2', o) || c.getContext('webgl', o);
    if (!gl) return false;
    const lose = gl.getExtension('WEBGL_lose_context');
    if (lose) lose.loseContext();
    return true;
  } catch {
    return false;
  }
}

// opts.variant: 'forest', 'ivory' or 'auto' (ivory in the light theme, forest in the dark one)
export function createField(host, opts = {}) {
  const pick = () => (opts.variant === 'auto' ? (darkTheme() ? 'forest' : 'ivory') : opts.variant);
  const look = () => ({ ...(VARIANTS[pick()] || VARIANTS.forest), ...(opts.look || {}) });
  let v = look();
  const reduce = opts.reduce ?? matchMedia('(prefers-reduced-motion: reduce)').matches;
  const small = innerWidth < 760;
  // no field on software-only graphics (no GPU): the page stays responsive and simply shows its plain background
  if (!window.__fieldSoftwareOk && !hardwareGL()) return null;
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: small ? 'low-power' : 'high-performance' });
  } catch {
    return null;
  }
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, small ? 1.5 : 1.75));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = v.exposure;
  renderer.setClearColor(0x000000, 0);
  renderer.domElement.setAttribute('aria-hidden', 'true');
  host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(v.fog, v.fogDensity);
  // the fog takes the page's own colors (light and dark themes differ): opts.fogFrom = ['--a', '--b', mix]
  const setFog = () => {
    const [a, b, k = 0.5] = opts.fogFrom || [];
    const css = getComputedStyle(host);
    const ca = a && css.getPropertyValue(a).trim(), cb = b && css.getPropertyValue(b).trim();
    try {
      if (ca && cb) scene.fog.color.set(ca).lerp(new THREE.Color(cb), k);
      else if (ca) scene.fog.color.set(ca);
      else scene.fog.color.set(v.fog);
    } catch {
      scene.fog.color.set(v.fog);
    }
  };
  setFog();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(renderer), 0.04).texture;

  // a long lens from far away: the blocks keep their scale across the frame instead of rushing at the viewer
  const cam = { fov: 16, y: 11, z: 44, lookZ: -14, ...(opts.camera || {}) };
  const camera = new THREE.PerspectiveCamera(cam.fov, 1, 1, 240);
  // the key light sits low behind the sheet, so the far stone shows a satin sheen that rolls with the swells; a weak
  // light from high on the right keeps the near blocks readable without a glare on the near slopes
  const key = new THREE.DirectionalLight(new THREE.Color(v.key[0]), v.key[1]);
  key.position.set(...(opts.keyAt || [-8, 6, -40]));
  const rim = new THREE.DirectionalLight(new THREE.Color(v.rim[0]), v.rim[1]);
  rim.position.set(...(opts.rimAt || [16, 14, -6]));
  const hemi = new THREE.HemisphereLight(new THREE.Color(v.hemi[0]), new THREE.Color(v.hemi[1]), v.hemi[2]);
  scene.add(key, rim, hemi);
  // the newest block is a light source: a soft pool of light around it, brighter for a moment on every new block
  const origin = new THREE.Vector2(...(opts.origin || [7, -9]));
  const pool = new THREE.PointLight(new THREE.Color(v.pool[0]), v.pool[1], 12, 1.7);
  pool.position.set(origin.x, 2.6, origin.y);
  scene.add(pool);
  let flash = 0;

  // the sheet: 1 unit per block, from just behind the camera's view to deep in the fog
  const W = 110, D = 130, NEAR = 24;
  const geo = new THREE.PlaneGeometry(W, D, small ? 110 : 220, small ? 130 : 260);
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, 0, NEAR - D / 2);
  // matte stone: a glossy coat catches the back light as a pale glare on the near slopes
  const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(v.base), roughness: v.rough, metalness: 0, envMapIntensity: v.env });
  const u = {
    uTime: { value: 0 }, uDrift: { value: 0 }, uAmp: { value: opts.amp ?? 0.85 },
    uTop: { value: new THREE.Color(v.top) }, uJoint: { value: v.joint }, uTone: { value: v.tone },
    uGlow: { value: new THREE.Color(v.wave) }, uEmit: { value: v.emit }, uOrigin: { value: origin },
    uPulse: { value: Array.from({ length: PULSES }, () => new THREE.Vector2(0, 0)) },
    uSpeed: { value: 9 }, uWidth: { value: 1.25 }, uLife: { value: 1.9 },
  };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = [
      'uniform float uTime;', 'uniform float uDrift;', 'uniform float uAmp;', 'varying vec2 vCell;', 'varying float vH;', SWELL,
      sh.vertexShader
        .replace('#include <beginnormal_vertex>', [
          '#include <beginnormal_vertex>',
          'vec2 fp = vec2(position.x, position.z - uDrift);',
          'float fe = 0.05;',
          'float fhx = (fieldSwell(fp + vec2(fe, 0.0), uTime) - fieldSwell(fp - vec2(fe, 0.0), uTime)) / (2.0 * fe) * uAmp;',
          'float fhz = (fieldSwell(fp + vec2(0.0, fe), uTime) - fieldSwell(fp - vec2(0.0, fe), uTime)) / (2.0 * fe) * uAmp;',
          'objectNormal = normalize(vec3(-fhx, 1.0, -fhz));',
        ].join('\n'))
        .replace('#include <begin_vertex>', [
          '#include <begin_vertex>',
          'vH = fieldSwell(fp, uTime);',
          'transformed.y += vH * uAmp;',
          'vCell = fp;',
        ].join('\n')),
    ].join('\n');
    sh.fragmentShader = [
      'uniform float uDrift;', 'uniform vec3 uTop;', 'uniform float uJoint;', 'uniform float uTone;', 'uniform vec3 uGlow;',
      'uniform float uEmit;', 'uniform vec2 uOrigin;', `uniform vec2 uPulse[${PULSES}];`, 'uniform float uSpeed;',
      'uniform float uWidth;', 'uniform float uLife;', 'varying vec2 vCell;', 'varying float vH;', SWELL,
      sh.fragmentShader
        .replace('#include <color_fragment>', [
          '#include <color_fragment>',
          // the joints between blocks: a fine groove, anti-aliased, fading out where it would shimmer in the distance
          'vec2 fCell = floor(vCell);',
          'vec2 fq = abs(fract(vCell) - 0.5);',
          'float fEdge = 0.5 - max(fq.x, fq.y);',
          'float fW = fwidth(vCell.x) + fwidth(vCell.y);',
          'float fJoint = (1.0 - smoothstep(0.012, 0.012 + fW * 0.8, fEdge)) * (1.0 - smoothstep(0.18, 0.55, fW));',
          // each block its own shade; crests of the swell catch a lighter tone
          'diffuseColor.rgb *= 1.0 + (fieldHash(fCell) - 0.5) * uTone;',
          'diffuseColor.rgb = mix(diffuseColor.rgb, uTop, clamp((vH + 0.35) / 0.8, 0.0, 1.0) * 0.55);',
          'diffuseColor.rgb *= 1.0 - fJoint * uJoint;',
          // the ring of light, crossing the blocks (the joints stay dark)
          'vec2 fc = vCell + vec2(0.0, uDrift);',
          'float fd = distance(fc, uOrigin);',
          'float fGlow = 0.0;',
          `for (int k = 0; k < ${PULSES}; k++) {`,
          '  if (uPulse[k].y <= 0.0) continue;',
          '  float ff = (fd - uPulse[k].x * uSpeed) / uWidth;',
          '  fGlow += exp(-ff * ff) * exp(-uPulse[k].x / uLife) * uPulse[k].y;',
          '}',
          'fGlow = min(fGlow, 1.0) * (1.0 - fJoint);',
          'diffuseColor.rgb = mix(diffuseColor.rgb, uGlow, fGlow * 0.3);',
        ].join('\n'))
        .replace('#include <emissivemap_fragment>', [
          '#include <emissivemap_fragment>',
          'totalEmissiveRadiance += uGlow * (fGlow * fGlow * uEmit + max(0.0, 1.0 - fd / 1.2) * 0.12 * (1.0 - fJoint));',
        ].join('\n')),
    ].join('\n');
  };
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  scene.add(mesh);

  // put the current look on the lights, the stone and the shader (again after a theme switch with variant 'auto')
  function applyLook() {
    renderer.toneMappingExposure = v.exposure;
    scene.fog.density = v.fogDensity;
    key.color.set(v.key[0]);
    key.intensity = v.key[1];
    rim.color.set(v.rim[0]);
    rim.intensity = v.rim[1];
    hemi.color.set(v.hemi[0]);
    hemi.groundColor.set(v.hemi[1]);
    hemi.intensity = v.hemi[2];
    pool.color.set(v.pool[0]);
    mat.color.set(v.base);
    mat.roughness = v.rough;
    mat.envMapIntensity = v.env;
    u.uTop.value.set(v.top);
    u.uJoint.value = v.joint;
    u.uTone.value = v.tone;
    u.uGlow.value.set(v.wave);
    u.uEmit.value = v.emit;
    setFog();
  }

  const pulses = [];
  let t = 0;
  const LIFE = 4.6;

  const view = { x: 0, y: 0, tx: 0, ty: 0 };
  const onPointer = (e) => {
    view.tx = (e.clientX / innerWidth - 0.5) * 2;
    view.ty = (e.clientY / innerHeight - 0.5) * 2;
  };
  if (!reduce && matchMedia('(hover: hover)').matches) addEventListener('pointermove', onPointer, { passive: true });

  function place() {
    view.x += (view.tx - view.x) * 0.04;
    view.y += (view.ty - view.y) * 0.04;
    camera.position.set(view.x * 1.4, cam.y - view.y * 0.4, cam.z);
    camera.lookAt(view.x * 0.6, 0, cam.lookZ);
  }

  let raf = 0, visible = true, last = performance.now(), acc = 0;
  const frame = small ? 1 / 30 : 1 / 60;
  const size = () => {
    const { width, height } = host.getBoundingClientRect();
    renderer.setSize(Math.max(1, width), Math.max(1, height), false);
    camera.aspect = width / Math.max(1, height);
    camera.updateProjectionMatrix();
  };
  const draw = () => {
    u.uTime.value = t;
    // the blocks drift slowly toward the viewer; the swells travel with them
    u.uDrift.value = reduce ? 0 : t * 0.2;
    for (let k = 0; k < PULSES; k++) {
      const p = pulses[k];
      u.uPulse.value[k].set(p ? t - p.t0 : 0, p ? p.k : 0);
    }
    pool.intensity = v.pool[1] + flash * v.pool[2];
    place();
    renderer.render(scene, camera);
  };
  const ro = new ResizeObserver(() => { size(); if (reduce) draw(); });
  ro.observe(host);
  size();
  const io = new IntersectionObserver(([e]) => {
    visible = e.isIntersecting;
    if (visible && !reduce) { last = performance.now(); loop(); }
  });
  io.observe(host);

  function advance(dt) {
    t += dt;
    while (pulses.length && t - pulses[0].t0 > LIFE) pulses.shift();
    flash *= Math.exp(-dt * 1.4);
  }
  function loop(now = performance.now()) {
    cancelAnimationFrame(raf);
    if (!visible || document.hidden) return;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    acc += dt;
    if (acc >= frame - 0.002) {
      advance(acc);
      acc = 0;
      draw();
    }
    raf = requestAnimationFrame(loop);
  }
  // follow the theme switch (data-theme on <html>) and the system setting
  const refresh = () => {
    v = look();
    applyLook();
    if (reduce) draw();
  };
  const themeMo = new MutationObserver(refresh);
  themeMo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] });
  const themeMq = matchMedia('(prefers-color-scheme: dark)');
  themeMq.addEventListener('change', refresh);
  const onVis = () => { if (!document.hidden && !reduce) { last = performance.now(); loop(); } };
  document.addEventListener('visibilitychange', onVis);
  if (reduce) draw();
  else loop();

  const api = {
    // the theme changed: take the page colors again
    refresh,
    // a block was sealed: send a ring of light across the field (k: 0.2 to 1, more transactions, more light)
    pulse(k = 1) {
      if (reduce) return;
      const s = clamp(k, 0.2, 1);
      pulses.push({ t0: t, k: s });
      flash = Math.min(1.4, flash + s);
      if (pulses.length > PULSES) pulses.shift();
    },
    // move the clock forward and draw one frame (screenshots and tests)
    step(sec = 0) {
      advance(sec);
      draw();
    },
    dispose() {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      themeMo.disconnect();
      themeMq.removeEventListener('change', refresh);
      document.removeEventListener('visibilitychange', onVis);
      removeEventListener('pointermove', onPointer);
      geo.dispose();
      mat.dispose();
      scene.environment?.dispose();
      pmrem.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
  host.field = api;
  return api;
}
