// The search for solutions on a graphics card, with WebGPU: the same program in the browser (mining-gpu-worker.js) and in the
// command-line miner (Node.js with the package "webgpu"). The card only names candidates; every one of them is computed again by
// mining-core.js before it counts, so a fault of a card or its driver never leaves this file as a solution.
import { createSearch, hashesPerSolution } from './mining-core.js';

const GROUP = 128, KEEP = 63;
const ROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];
const RC = [0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n, 0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n, 0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an, 0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n, 0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an, 0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n];
const rol = (v, n) => (n === 0 ? v : n === 32 ? `${v}.yx` : n < 32 ? `((${v} << vec2u(${n}u)) | (${v}.yx >> vec2u(${32 - n}u)))` : `((${v}.yx << vec2u(${n - 32}u)) | (${v} >> vec2u(${64 - n}u)))`);

/** Keccak-f[1600] written out lane by lane; a lane is (low word, high word). */
export function shader() {
  const L = Array.from({ length: 25 }, (_, i) => i), x5 = [0, 1, 2, 3, 4], round = [];
  for (const x of x5) round.push(`let c${x} = ${x5.map((y) => `a${x + 5 * y}`).join(' ^ ')};`);
  for (const x of x5) round.push(`let d${x} = c${(x + 4) % 5} ^ ${rol(`c${(x + 1) % 5}`, 1)};`);
  for (const i of L) { const x = i % 5, y = (i - x) / 5; round.push(`let t${i} = a${i} ^ d${x}; let b${y + 5 * ((2 * x + 3 * y) % 5)} = ${rol(`t${i}`, ROT[i])};`); }
  for (const i of L) { const x = i % 5, y = i - x; round.push(`a${i} = b${i} ^ (~b${((x + 1) % 5) + y} & b${((x + 2) % 5) + y});`); }
  const lane = (i) => (i >= 17 ? 'vec2u(0u)' : i === 12 ? 'vec2u(w(24u), w(25u) | ((n >> 24u) << 16u) | (((n >> 16u) & 255u) << 24u))' : i === 13 ? 'vec2u(w(26u) | ((n >> 8u) & 255u) | ((n & 255u) << 8u), w(27u))' : `vec2u(w(${2 * i}u), w(${2 * i + 1}u))`);
  return `@group(0) @binding(0) var<uniform> job: array<vec4u, 9>;
struct Out { count: atomic<u32>, at: array<u32, ${KEEP}> }
@group(0) @binding(1) var<storage, read_write> out: Out;
const RC = array<vec2u, 24>(${RC.map((r) => `vec2u(${r & 0xffffffffn}u, ${r >> 32n}u)`).join(', ')});
fn w(i: u32) -> u32 { return job[i >> 2u][i & 3u]; }
@compute @workgroup_size(${GROUP}) fn main(@builtin(global_invocation_id) id: vec3u) {
  let n = w(34u) + id.x;
  ${L.map((i) => `var a${i} = ${lane(i)};`).join(' ')}
  for (var r = 0u; r < 24u; r++) {
    ${round.join('\n    ')}
    a0 ^= RC[r];
  }
  let h = a0.x;
  let top = ((h & 255u) << 24u) | ((h & 65280u) << 8u) | ((h >> 8u) & 65280u) | (h >> 24u);
  if (top <= w(35u)) { let k = atomicAdd(&out.count, 1u); if (k < ${KEEP}u) { out.at[k] = id.x; } }
}`;
}

/** gpu: navigator.gpu, or what the package "webgpu" makes. Answers null when there is no card that can do it. */
export async function createGpuSearch(gpu, { software = false } = {}) {
  const adapter = gpu && (await gpu.requestAdapter({ powerPreference: 'high-performance' }));
  if (!adapter) return null;
  const info = adapter.info || {}, name = [info.description || info.device || info.vendor, info.architecture].filter(Boolean).join(' ') || 'graphics card';
  if (!software && (adapter.isFallbackAdapter || info.isFallbackAdapter || /swiftshader|llvmpipe|basic render/i.test(name))) return null; // a card imitated by the processor is slower than the processor
  const device = await adapter.requestDevice();
  let lost = false; device.lost?.then(() => { lost = true; });
  const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module: device.createShaderModule({ code: shader() }), entryPoint: 'main' } });
  const U = 0x40, S = 0x80, SRC = 0x4, DST = 0x8, READ = 0x1, size = 4 * (KEEP + 1); // GPUBufferUsage, which Node does not have as a global
  const input = device.createBuffer({ size: 144, usage: U | DST }), out = device.createBuffer({ size, usage: S | SRC | DST }), back = device.createBuffer({ size, usage: READ | DST });
  const bind = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: input } }, { binding: 1, resource: { buffer: out } }] });
  const most = Math.min(65535, device.limits.maxComputeWorkgroupsPerDimension);
  let job = null, words = null, top = 0, counter = 0n, groups = 64, limit = most;
  return {
    name,
    held: [gpu, adapter], // Node: the card goes away with the last reference to it
    get lost() { return lost; },
    setJob(j) {
      const s = createSearch(j); // checks the job
      job = j; words = s.block(); top = Number(BigInt(j.target) >> 224n); counter = 0n;
      limit = Math.max(1, Math.min(most, Math.ceil(hashesPerSolution(j.target) / GROUP))); // about one solution in a step at most
      groups = Math.min(groups, limit);
    },
    /** One step: { hashes, found }, found as in createSearch().run(). */
    async run() {
      const low = Number(counter & 0xffffffffn), room = Math.ceil((2 ** 32 - low) / GROUP), g = Math.max(1, Math.min(groups, room)), j = job, at = counter, t0 = performance.now();
      const data = new Uint32Array(36); data.set(words.at(at)); data[34] = low; data[35] = top;
      device.queue.writeBuffer(input, 0, data); device.queue.writeBuffer(out, 0, new Uint32Array(KEEP + 1));
      const e = device.createCommandEncoder(), p = e.beginComputePass(); p.setPipeline(pipeline); p.setBindGroup(0, bind); p.dispatchWorkgroups(g); p.end(); e.copyBufferToBuffer(out, 0, back, 0, size); device.queue.submit([e.finish()]);
      await back.mapAsync(READ); const r = new Uint32Array(back.getMappedRange().slice(0)); back.unmap();
      const ms = performance.now() - t0; counter += BigInt(g * GROUP);
      if (ms < 60) groups = Math.min(limit, groups * 2); else if (ms > 180) groups = Math.max(1, groups >> 1); // short steps keep the screen smooth
      const found = []; for (let i = 0; i < Math.min(KEEP, r[0]); i++) found.push(...createSearch({ ...j, start: at + BigInt(r[1 + i]) }).run(1));
      return { hashes: g * GROUP, found, candidates: r[0] };
    },
    close() { device.destroy(); },
  };
}
