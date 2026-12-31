'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { fork } = require('node:child_process');
const { decodeParams } = require('./abi-safe.js');

const BIN_URL = 'https://binaries.soliditylang.org/bin/';
const COMPILE_TIMEOUT_MS = 180000;
// The service may take 2 GB in all (MemoryMax) and slows down from 1.5 GB (MemoryHigh); the explorer itself needs about 0.4 GB.
const COMPILE_MEMORY = Number(process.env.COMPILE_MEMORY_MB || 1024) * 1048576;
const memoryOf = (pid) => { try { return Number(fs.readFileSync(`/proc/${pid}/statm`, 'utf8').split(' ')[1]) * 4096; } catch { return 0; } };
const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
const EVM_VERSIONS = ['homestead', 'tangerineWhistle', 'spuriousDragon', 'byzantium', 'constantinople',
  'petersburg', 'istanbul', 'berlin', 'london', 'paris', 'shanghai', 'cancun'];
const RE_VERSION = /^v?(\d+\.\d+\.\d+)\+commit\.[0-9a-f]{8}$/;

const verifyError = (message) => Object.assign(new Error(message), { status: 400 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchRetry(url, timeoutMs, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (r.ok || r.status < 500) return r;
      last = new Error('HTTP ' + r.status);
    } catch (e) {
      last = e;
    }
    if (i < tries - 1) await sleep(1000 * 3 ** i);
  }
  throw last;
}

function createVerifier({ dataDir, log = () => {}, pins = null }) {
  const solcDir = path.join(dataDir, 'solc');
  fs.mkdirSync(solcDir, { recursive: true });
  let listCache = { at: 0, list: null };
  let waiting = 0;
  const maxWaiting = Number(process.env.VERIFY_MAX_WAITING) || 8;
  // The Sourcify API verifies without sign-in, so its callers may fill at most `maxAnon` of the places (the rest stay free for
  // signed-in users of the Verify page), and every caller (a wallet address, or for the API an IP) has at most `perCaller`
  // verifications waiting or compiling at once.
  const maxAnon = Number(process.env.VERIFY_MAX_ANON) || Math.max(1, Math.floor(maxWaiting / 2));
  const perCaller = Number(process.env.VERIFY_PER_CALLER) || 2;
  const anonCompileMs = Number(process.env.VERIFY_ANON_COMPILE_MS) || 60000;
  let anonWaiting = 0;
  const byCaller = new Map();

  // The compiler builds and their SHA-256 come from lib/solc-pins.json in this repository, made by scripts/solc-pins.sh from the
  // official list cross-checked with the GitHub mirror. Only a pinned file is ever run: a changed list or file on the download
  // host is refused.
  const PINNED = pins || require('./solc-pins.json');
  async function solcList() {
    if (PINNED) return PINNED;
    if (listCache.list && Date.now() - listCache.at < 3600e3) return listCache.list;
    const file = path.join(solcDir, 'list.json');
    try {
      const r = await fetchRetry(BIN_URL + 'list.json', 20000);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const list = await r.json();
      fs.writeFileSync(file, JSON.stringify(list));
      listCache = { at: Date.now(), list };
    } catch (e) {
      if (!fs.existsSync(file)) {
        throw Object.assign(new Error(`Cannot reach binaries.soliditylang.org for the compiler list (${e.message}).`), { status: 503 });
      }
      listCache = { at: Date.now(), list: JSON.parse(fs.readFileSync(file, 'utf8')) };
    }
    return listCache.list;
  }

  async function versions() {
    const list = await solcList();
    const out = [];
    for (const b of list.builds) {
      if (b.prerelease) continue;
      const [ma, mi, pa] = b.version.split('.').map(Number);
      if (ma === 0 && (mi < 4 || (mi === 4 && pa < 11))) continue;
      out.push({ version: 'v' + b.longVersion, release: b.version, cached: fs.existsSync(path.join(solcDir, b.path)) });
    }
    return out.reverse();
  }

  async function soljsonPath(version) {
    if (!RE_VERSION.test(version)) throw verifyError('Compiler version must look like v0.8.24+commit.e11b9ed9.');
    const list = await solcList();
    const build = list.builds.find((b) => 'v' + b.longVersion === (version.startsWith('v') ? version : 'v' + version));
    if (!build) throw verifyError(`Unknown compiler version ${version} (this explorer runs only the pinned solc releases; ask OysBio to add a newer one).`);
    const file = path.join(solcDir, path.basename(build.path));
    // A build is used only with the SHA-256 of the official compiler list.
    const want = String(build.sha256 || '').replace(/^0x/, '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(want)) throw Object.assign(new Error(`The compiler list has no SHA-256 for solc ${version}; it is not used.`), { status: 503 });
    const ok = (buf) => crypto.createHash('sha256').update(buf).digest('hex') === want;
    if (fs.existsSync(file) && ok(fs.readFileSync(file))) return file;
    log(`Downloading the compiler ${version} ...`);
    const r = await fetchRetry(BIN_URL + build.path, 120000);
    if (!r.ok) throw Object.assign(new Error(`Could not download solc ${version} (HTTP ${r.status}).`), { status: 503 });
    const buf = Buffer.from(await r.arrayBuffer());
    if (!ok(buf)) throw Object.assign(new Error(`Downloaded solc ${version} failed its checksum.`), { status: 503 });
    fs.writeFileSync(file + '.tmp', buf);
    fs.renameSync(file + '.tmp', file);
    return file;
  }

  // One compilation in a process of its own. Its memory is read five times a second and it is ended above the limit, so
  // an input made to eat memory ends its own compilation and nothing else.
  function compile(soljson, input, timeoutMs = COMPILE_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      const p = fork(path.join(__dirname, 'compile-worker.js'), [], { env: {}, execArgv: ['--no-warnings', '--max-old-space-size=1024'], stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced' });
      // the compiler runs at the lowest CPU priority, inside the CPU and memory limits of the explorer service (CPUQuota,
      // MemoryMax), so a compilation only ever uses time nothing else wants
      try { require('node:os').setPriority(p.pid, 19); } catch { /* not allowed or already ended: the limits above still hold */ }
      let done = false;
      const end = (f, v) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearInterval(watch);
        p.kill('SIGKILL');
        f(v);
      };
      const timer = setTimeout(() => {
        const more = timeoutMs < COMPILE_TIMEOUT_MS ? ` The Verify page of the explorer (after sign-in) allows ${COMPILE_TIMEOUT_MS / 1000} s.` : '';
        end(reject, verifyError(`Compilation took longer than ${timeoutMs / 1000} s and was stopped.${more}`));
      }, timeoutMs);
      const watch = setInterval(() => {
        if (memoryOf(p.pid) > COMPILE_MEMORY) end(reject, verifyError(`Compilation needed more than ${COMPILE_MEMORY / 1048576} MB of memory and was stopped.`));
      }, 200);
      p.once('message', (m) => {
        if (m.error) return end(reject, verifyError('Compiler crashed: ' + m.error));
        try { end(resolve, JSON.parse(m.output)); } catch (e) { end(reject, verifyError('Compiler crashed: ' + e.message)); }
      });
      p.once('error', (e) => end(reject, verifyError('Compiler crashed: ' + e.message)));
      p.once('exit', (code, signal) => end(reject, verifyError(`Compiler crashed: ${signal || `code ${code}`}`)));
      p.send({ soljson, input: JSON.stringify(input) }, (e) => { if (e) end(reject, verifyError('Compiler crashed: ' + e.message)); });
    });
  }

  function buildInput(req) {
    let sources;
    let settings;
    if (req.mode === 'standard-json') {
      let j = req.standardJson;
      try {
        if (typeof j === 'string') j = JSON.parse(j);
      } catch {
        throw verifyError('The standard JSON input is not valid JSON.');
      }
      if (!j || typeof j !== 'object' || !j.sources) throw verifyError('Standard JSON input must contain "sources".');
      if (j.language && j.language !== 'Solidity') throw verifyError('Only Solidity is supported.');
      sources = {};
      for (const [name, s] of Object.entries(j.sources)) {
        if (!s || typeof s.content !== 'string') throw verifyError(`Source "${name}" must include its "content" (URLs are not fetched).`);
        sources[name] = { content: s.content };
      }
      settings = { ...(j.settings || {}) };
    } else {
      if (typeof req.source !== 'string' || !req.source.trim()) throw verifyError('Paste the Solidity source code.');
      const fileName = /^[\w.\-/]{1,120}\.sol$/.test(req.fileName || '') ? req.fileName : 'Contract.sol';
      sources = { [fileName]: { content: req.source } };
      settings = { optimizer: { enabled: !!req.optimizer, runs: Number(req.runs) || 200 } };
      if (req.evmVersion && req.evmVersion !== 'default') settings.evmVersion = req.evmVersion;
      if (req.viaIR) settings.viaIR = true;
    }
    if (settings.evmVersion && !EVM_VERSIONS.includes(settings.evmVersion)) throw verifyError(`Unknown EVM version "${settings.evmVersion}".`);
    const size = Object.values(sources).reduce((n, s) => n + Buffer.byteLength(s.content), 0);
    if (size > MAX_SOURCE_BYTES) throw verifyError('Sources are larger than 8 MB.');
    delete settings.modelChecker;
    settings.outputSelection = {
      '*': {
        // no 'metadata': nothing reads it, and its size grows with the square of the number of files
        '*': ['abi', 'evm.bytecode.object', 'evm.bytecode.linkReferences',
          'evm.deployedBytecode.object', 'evm.deployedBytecode.linkReferences', 'evm.deployedBytecode.immutableReferences'],
      },
    };
    return { language: 'Solidity', sources, settings };
  }

  const callersOf = (who) => [...new Set([].concat(who.callers || [], who.caller || []).filter(Boolean))];

  // null when a verification of this caller would be accepted now, else the error it would get
  function refusal(who = {}) {
    const busy = (msg) => Object.assign(new Error(msg), { status: 503 });
    if (waiting >= maxWaiting) return busy('The verifier is busy with other contracts. Try again in a minute.');
    if (who.anonymous && anonWaiting >= maxAnon) {
      return busy('The verifier is busy with other contracts. Try again in a minute, or sign in on the Verify page of the explorer.');
    }
    if (callersOf(who).some((c) => (byCaller.get(c) || 0) >= perCaller)) {
      return Object.assign(new Error(`You already have ${perCaller} verifications waiting. Try again when they are done.`), { status: 429 });
    }
    return null;
  }

  // takes a place in the queue at once (throws the refusal); release() gives it back, once. The Sourcify API reserves when it
  // accepts a request, before its RPC reads, so a refused caller never gets a job.
  function reserve(who = {}) {
    const no = refusal(who);
    if (no) throw no;
    const callers = callersOf(who);
    const anonymous = !!who.anonymous;
    waiting++;
    if (anonymous) anonWaiting++;
    for (const c of callers) byCaller.set(c, (byCaller.get(c) || 0) + 1);
    let done = false;
    return {
      release() {
        if (done) return;
        done = true;
        waiting--;
        if (anonymous) anonWaiting--;
        for (const c of callers) {
          const n = (byCaller.get(c) || 1) - 1;
          if (n > 0) byCaller.set(c, n);
          else byCaller.delete(c);
        }
      },
    };
  }

  // one compile at a time; a signed-in job starts before API jobs that have not started yet, so API callers cannot keep a Verify
  // page user waiting behind a long line
  const line = [];
  let compiling = false;
  function pump() {
    if (compiling || !line.length) return;
    let i = line.findIndex((j) => !j.anonymous);
    if (i < 0) i = 0;
    const job = line.splice(i, 1)[0];
    compiling = true;
    Promise.resolve().then(job.fn).then(job.resolve, job.reject).finally(() => {
      compiling = false;
      pump();
    });
  }

  function verify(args, who = {}, ticket = null) {
    let t = ticket;
    try {
      if (!t) t = reserve(who);
    } catch (e) {
      return Promise.reject(e);
    }
    const anonymous = !!who.anonymous;
    // API jobs compile at most VERIFY_ANON_COMPILE_MS (the Verify page keeps the full limit)
    const timeoutMs = anonymous ? Math.min(COMPILE_TIMEOUT_MS, anonCompileMs) : COMPILE_TIMEOUT_MS;
    return new Promise((resolve, reject) => {
      line.push({ anonymous, fn: () => verifyNow(args, timeoutMs), resolve, reject });
      pump();
    }).finally(() => t.release());
  }

  async function verifyNow({ address, code, creationInput, request }, timeoutMs = COMPILE_TIMEOUT_MS) {
    if (!code || code === '0x') throw verifyError('There is no contract at this address.');
    const input = buildInput(request);
    const soljson = await soljsonPath(String(request.compilerVersion || ''));
    const started = Date.now();
    const out = await compile(soljson, input, timeoutMs);
    const errors = (out.errors || []).filter((e) => e.severity === 'error');
    if (errors.length) {
      throw verifyError('Compilation failed:\n' + errors.slice(0, 5).map((e) => e.formattedMessage || e.message).join('\n'));
    }
    const onchain = code.slice(2).toLowerCase();
    const wanted = String(request.contractName || '').trim();
    // With settings.metadata.appendCBOR set to false the compiled code carries no metadata at all, so nothing may be cut off or
    // masked as "metadata": the code must then match exactly.
    const cbor = !(input.settings.metadata && input.settings.metadata.appendCBOR === false);

    // A second compilation of the same input with one newline added at the end of every source. It changes every metadata hash
    // and no instruction, so the bytes that differ between the two builds show where the metadata hashes are (the way Sourcify
    // finds them for viaIR builds). It runs only when the first build already matches the code everywhere outside
    // metadata-hash-shaped bytes (the pre-checks below), at most once per job, with the same time limit as the first one. If it
    // fails, nothing is masked.
    let second;
    const confirmBuild = () => {
      if (second === undefined) {
        const input2 = { ...input, sources: Object.fromEntries(Object.entries(input.sources).map(([k, v]) => [k, { content: v.content + '\n' }])) };
        second = compile(soljson, input2, timeoutMs).then(
          (o) => ((o.errors || []).some((e) => e.severity === 'error') ? null : o),
          (e) => {
            log(`Second compilation for the metadata check failed: ${e.message}`);
            return null;
          }
        );
      }
      return second;
    };
    const twinOf = (o, file, name) => (o && o.contracts && o.contracts[file] && o.contracts[file][name]) || null;
    // Constructor arguments: first the plain way; then, only if the creation code differs from the transaction input
    // in metadata-hash-shaped bytes alone, again with the confirmed metadata hashes of the creation code masked.
    async function ctorOf(file, name, c) {
      const plain = constructorArgs(c, creationInput);
      if (plain.found || !cbor || !creationInput) return plain;
      const creation = c.evm && c.evm.bytecode && c.evm.bytecode.object;
      if (!creation) return plain;
      const linkRefs = refsOf(c.evm.bytecode.linkReferences, null);
      if (!constructorArgs(c, creationInput, { metadataHashes: hashRegions(creation, linkRefs) }).found) return plain;
      const c2 = twinOf(await confirmBuild(), file, name);
      const regions = c2 && c2.evm && c2.evm.bytecode ? metadataHashRegions(creation, c2.evm.bytecode.object, linkRefs) : null;
      if (!regions || !regions.length) return plain;
      const masked = constructorArgs(c, creationInput, { metadataHashes: regions });
      return masked.found ? masked : plain;
    }
    const resultOf = (file, name, c, match, ctor) => {
      const settings = input.settings;
      return {
        address,
        match,
        name,
        file,
        compiler: request.compilerVersion.startsWith('v') ? request.compilerVersion : 'v' + request.compilerVersion,
        optimizer: !!(settings.optimizer && settings.optimizer.enabled),
        runs: settings.optimizer && settings.optimizer.enabled ? settings.optimizer.runs ?? 200 : null,
        evmVersion: settings.evmVersion || 'default',
        viaIR: !!settings.viaIR,
        abi: c.abi,
        sources: Object.fromEntries(Object.entries(input.sources).map(([k, v]) => [k, v.content])),
        settings: { ...settings, outputSelection: undefined },
        constructorArgs: ctor.hex,
        constructorDecoded: ctor.decoded,
        license: licenseOf(input.sources[file] && input.sources[file].content),
        seconds: (Date.now() - started) / 1000,
      };
    };

    const tried = [];
    const maybe = [];
    for (const [file, contracts] of Object.entries(out.contracts || {})) {
      for (const [name, c] of Object.entries(contracts)) {
        if (wanted && wanted !== name && wanted !== `${file}:${name}`) continue;
        const deployed = c.evm && c.evm.deployedBytecode;
        if (!deployed || !deployed.object) continue;
        tried.push(`${file}:${name} (${deployed.object.length / 2} bytes)`);
        const match = compareRuntime(deployed, onchain, { cbor });
        if (match) return resultOf(file, name, c, match, await ctorOf(file, name, c));
        // cheap pre-check with every metadata-hash-shaped place of this build masked: the confirmed places are some of
        // these, so a contract that fails here cannot match with the confirmed ones either
        const refs = refsOf(deployed.linkReferences, deployed.immutableReferences);
        if (cbor && compareRuntime(deployed, onchain, { cbor, metadataHashes: hashRegions(deployed.object, refs) })) maybe.push([file, name, c]);
      }
    }
    if (maybe.length) {
      const out2 = await confirmBuild();
      for (const [file, name, c] of maybe) {
        const deployed = c.evm.deployedBytecode;
        const c2 = twinOf(out2, file, name);
        const twin = c2 && c2.evm && c2.evm.deployedBytecode && c2.evm.deployedBytecode.object;
        if (!twin) continue;
        const regions = metadataHashRegions(deployed.object, twin, refsOf(deployed.linkReferences, deployed.immutableReferences));
        if (!regions || !regions.length) continue;
        const match = compareRuntime(deployed, onchain, { cbor, metadataHashes: regions });
        if (match) return resultOf(file, name, c, match, await ctorOf(file, name, c));
      }
    }
    if (!tried.length) {
      throw verifyError(wanted ? `No deployable contract named "${wanted}" in the output.` : 'The sources contain no deployable contract.');
    }
    throw verifyError(
      `The compiled bytecode does not match the code at ${address} (${onchain.length / 2} bytes).\n` +
        `Compared: ${tried.slice(0, 8).join(', ')}.\n` +
        'Check the compiler version, optimizer and runs, EVM version (the one the contract was built with: ' +
        '"paris", "shanghai" or "cancun" on OysBio Chain), and that the source is exactly what was deployed.'
    );
  }

  return { versions, verify, refusal, reserve, buildInput, compile, queued: () => waiting };
}

function splice(hex, start, length, fill) {
  return hex.slice(0, start * 2) + fill + hex.slice((start + length) * 2);
}

function stripMetadata(hex) {
  if (hex.length < 4) return hex;
  const len = parseInt(hex.slice(-4), 16);
  const total = (len + 2) * 2;
  if (len > 0 && total <= hex.length && /^a[1-9a-f]$/.test(hex.slice(hex.length - total, hex.length - total + 2))) {
    return hex.slice(0, hex.length - total);
  }
  return hex;
}

// Partial match with every compiler metadata hash ignored
//
// solc ends the code of every contract with a CBOR block that holds the hash of the contract's metadata (sources, comments,
// settings). A contract that embeds another one (type(C).creationCode, `new C()`) carries the child's block inside its own code
// too, so a changed comment changes bytes in the middle of the parent, not only at its end. A partial match ignores these hashes
// and nothing else:
//   1. The places come from the compiled output only, never from the on-chain code. Strict solc CBOR blocks are looked
//      for in the compiled code (findEnvelopes), and a place counts only if a second build of the same input with a
//      newline added to every source (this changes the metadata and no instruction) changes its hash bytes, while
//      every byte that differs between the two builds lies inside such a place (metadataHashRegions). A look-alike
//      block in a string literal stays the same in both builds and is never masked; if the second build differs
//      anywhere else, or in length, nothing is masked at all.
//   2. Only the 32 hash bytes are masked. The block around them (map byte, keys, the multihash prefix 1220, the solc
//      version bytes, the 2-byte length) must be byte-identical in the on-chain code at the same offset, and so must
//      every other byte; the lengths must be equal (maskedEqual).
// So every instruction and every jump target is the same as in the compiled code. The masked bytes are data that solc places
// after the code and never runs; code may read them (an embedded child's code, and with it a CREATE2 address), which is what a
// partial match states: the same code, built from sources whose comments or metadata differ. An exact match still needs every
// byte equal.

// the bytes of a hex string; -1 for a pair that is not hex (link placeholders such as __$...$__)
function toBytes(hex) {
  const b = new Int16Array(hex.length >> 1);
  for (let i = 0; i < b.length; i++) {
    const pair = hex.substr(i * 2, 2);
    b[i] = /^[0-9a-f]{2}$/.test(pair) ? parseInt(pair, 16) : -1;
  }
  return b;
}

const textKey = (s) => [0x60 + s.length, ...Buffer.from(s, 'latin1')];
const KEY_IPFS = textKey('ipfs');
const KEY_BZZR0 = textKey('bzzr0');
const KEY_BZZR1 = textKey('bzzr1');
const KEY_EXPERIMENTAL = textKey('experimental');
const KEY_SOLC = textKey('solc');
const bytesAt = (b, p, want) => want.every((x, k) => b[p + k] === x);

// The solc metadata block that starts at byte i, or null. Only the shapes solc writes are accepted: a CBOR map of 1 to
// 3 entries in solc's order: one hash ("ipfs": 0x58 0x22 0x12 0x20 + 32 bytes, or "bzzr0"/"bzzr1": 0x58 0x20 +
// 32 bytes), then optionally "experimental": true, then optionally "solc" (3 version bytes, or a version text for a
// prerelease), followed by the block's own length in 2 bytes. A block without a hash has nothing to mask: null.
function envelopeAt(b, i) {
  const n = b[i] - 0xa0;
  if (n < 1 || n > 3) return null;
  let p = i + 1;
  let hash = -1;
  let stage = 0; // 1 after the hash, 2 after "experimental", 3 after "solc"
  for (let k = 0; k < n; k++) {
    if (stage < 1 && bytesAt(b, p, KEY_IPFS)) {
      p += KEY_IPFS.length;
      if (!bytesAt(b, p, [0x58, 0x22, 0x12, 0x20])) return null;
      hash = p + 4;
      p += 4 + 32;
      stage = 1;
    } else if (stage < 1 && (bytesAt(b, p, KEY_BZZR0) || bytesAt(b, p, KEY_BZZR1))) {
      p += KEY_BZZR0.length;
      if (!bytesAt(b, p, [0x58, 0x20])) return null;
      hash = p + 2;
      p += 2 + 32;
      stage = 1;
    } else if (stage < 2 && bytesAt(b, p, KEY_EXPERIMENTAL)) {
      p += KEY_EXPERIMENTAL.length;
      if (b[p] !== 0xf5) return null;
      p += 1;
      stage = 2;
    } else if (stage < 3 && bytesAt(b, p, KEY_SOLC)) {
      p += KEY_SOLC.length;
      if (b[p] === 0x43) {
        p += 4;
      } else {
        let len;
        if (b[p] >= 0x60 && b[p] <= 0x77) {
          len = b[p] - 0x60;
          p += 1;
        } else if (b[p] === 0x78 && b[p + 1] >= 24) {
          len = b[p + 1];
          p += 2;
        } else {
          return null;
        }
        for (let j = p; j < p + len; j++) if (!(b[j] >= 0x20 && b[j] <= 0x7e)) return null;
        p += len;
      }
      stage = 3;
    } else {
      return null;
    }
  }
  if (hash < 0 || p + 2 > b.length) return null;
  if (b[p] * 256 + b[p + 1] !== p - i) return null;
  for (let j = hash; j < hash + 32; j++) if (b[j] < 0) return null;
  return { start: i, hash, end: p + 2 };
}

// every solc-shaped metadata block in a hex string: { start, hash (first hash byte), end } in bytes
function findEnvelopes(hex) {
  const b = toBytes(String(hex || '').toLowerCase());
  const found = [];
  for (let i = 0; i < b.length; i++) {
    if (b[i] >= 0xa1 && b[i] <= 0xa3) {
      const e = envelopeAt(b, i);
      if (e) found.push(e);
    }
  }
  return found;
}

// link references and immutable references as [{ start, length }]
function refsOf(linkReferences, immutableReferences) {
  const out = [];
  for (const file of Object.values(linkReferences || {})) for (const refs of Object.values(file)) out.push(...refs);
  for (const refs of Object.values(immutableReferences || {})) out.push(...refs);
  return out.map((r) => ({ start: r.start, length: r.length }));
}

const overlaps = (a, b) => a.start < b.start + b.length && b.start < a.start + a.length;
// sorted; null as soon as two places overlap each other or a link/immutable reference: then nothing is masked
function cleanRegions(regions, refs) {
  const sorted = [...regions].sort((x, y) => x.start - y.start);
  for (let k = 0; k < sorted.length; k++) {
    if (k > 0 && overlaps(sorted[k - 1], sorted[k])) return null;
    if ((refs || []).some((r) => overlaps(r, sorted[k]))) return null;
  }
  return sorted;
}

// The hash bytes of every solc-shaped block of ONE build, not confirmed. Used only as a pre-check before the second
// build: a contract that differs from the chain outside these places cannot match with the confirmed places either.
function hashRegions(hex, refs = []) {
  return cleanRegions(findEnvelopes(hex).map((e) => ({ start: e.hash, length: 32 })), refs);
}

// The confirmed metadata hashes of a contract, from two builds of the same input that differ only in their metadata
// (a: the build that is compared, b: the same input with a newline added to every source). null: mask nothing.
function metadataHashRegions(a, b, refs = []) {
  a = String(a || '').toLowerCase();
  b = String(b || '').toLowerCase();
  if (!a || a.length !== b.length || a.length % 2) return null;
  const regions = [];
  for (const e of findEnvelopes(a)) {
    // the block around the hash must be the same in both builds
    if (a.slice(e.start * 2, e.hash * 2) !== b.slice(e.start * 2, e.hash * 2)) return null;
    if (a.slice((e.hash + 32) * 2, e.end * 2) !== b.slice((e.hash + 32) * 2, e.end * 2)) return null;
    // a block whose hash stays the same is no metadata hash (for example a look-alike in a string literal)
    if (a.slice(e.hash * 2, (e.hash + 32) * 2) !== b.slice(e.hash * 2, (e.hash + 32) * 2)) regions.push({ start: e.hash, length: 32 });
  }
  const clean = cleanRegions(regions, refs);
  if (!clean) return null;
  // every byte that changed with the metadata must lie inside a confirmed hash; otherwise the code itself depends on
  // more than the metadata, and nothing is masked
  for (let i = 0; i < a.length; i += 2) {
    if (a[i] === b[i] && a[i + 1] === b[i + 1]) continue;
    const at = i / 2;
    if (!clean.some((r) => at >= r.start && at < r.start + r.length)) return null;
  }
  return clean;
}

// true when both hex strings have the same length and are equal outside the given (sorted) byte ranges
function maskedEqual(compiled, chain, regions) {
  if (!regions || compiled.length !== chain.length) return false;
  let at = 0;
  for (const r of regions) {
    if (r.start < at || (r.start + r.length) * 2 > compiled.length) return false;
    if (compiled.slice(at * 2, r.start * 2) !== chain.slice(at * 2, r.start * 2)) return false;
    at = r.start + r.length;
  }
  return compiled.slice(at * 2) === chain.slice(at * 2);
}

// true when the last thing in the code is a solc metadata block with a hash of the metadata
function endsWithHash(hex) {
  const start = stripMetadata(hex).length / 2;
  return start < hex.length / 2 && !!envelopeAt(toBytes(hex.slice(start * 2)), 0);
}

// opts.cbor === false: the build has no metadata block (appendCBOR false), so the whole code must be equal (a partial match).
// opts.metadataHashes: byte ranges to ignore, from metadataHashRegions (or hashRegions, for the pre-check only).
function compareRuntime(deployed, onchainHex, opts = {}) {
  const cbor = opts.cbor !== false;
  let compiled = deployed.object.toLowerCase();
  let chain = onchainHex;
  if (compiled.length !== chain.length) {
    if (!cbor || stripMetadata(compiled).length !== stripMetadata(chain).length) return null;
  }
  for (const file of Object.values(deployed.linkReferences || {})) {
    for (const refs of Object.values(file)) {
      for (const r of refs) compiled = splice(compiled, r.start, r.length, chain.slice(r.start * 2, (r.start + r.length) * 2));
    }
  }
  if (compiled.startsWith('73' + '00'.repeat(20)) && chain.startsWith('73')) {
    compiled = '73' + chain.slice(2, 42) + compiled.slice(42);
  }
  for (const refs of Object.values(deployed.immutableReferences || {})) {
    for (const r of refs) chain = splice(chain, r.start, r.length, '00'.repeat(r.length));
  }
  // Without the hash of its metadata at the end of the code, equal bytes say nothing about comments, names inside the contract or
  // the parameter names of the ABI: such a build is a partial match at most.
  if (compiled === chain) return cbor && endsWithHash(compiled) ? 'exact' : 'partial';
  if (!cbor) return null;
  const a = stripMetadata(compiled);
  const b = stripMetadata(chain);
  if (a.length > 0 && a === b) return 'partial';
  if (opts.metadataHashes && opts.metadataHashes.length && maskedEqual(compiled, chain, opts.metadataHashes)) return 'partial';
  return null;
}

// found: the creation code was recognised at the start of the input (hex and decoded may still be null: no arguments)
function constructorArgs(c, creationInput, opts = {}) {
  const none = { hex: null, decoded: null, found: false };
  const creation = c.evm && c.evm.bytecode && c.evm.bytecode.object;
  if (!creation || !creationInput || creationInput.length < 2) return none;
  let input = creationInput.slice(2).toLowerCase();
  let code = creation.toLowerCase();
  for (const file of Object.values(c.evm.bytecode.linkReferences || {})) {
    for (const refs of Object.values(file)) {
      for (const r of refs) code = splice(code, r.start, r.length, input.slice(r.start * 2, (r.start + r.length) * 2));
    }
  }
  if (input.length < code.length) return none;
  const prefix = stripMetadata(code);
  if (input.slice(0, prefix.length) !== prefix) {
    // the same rule as for the runtime code: only confirmed metadata hashes may differ, every other byte is equal
    const regions = opts.metadataHashes;
    if (!regions || !regions.length || !maskedEqual(code, input.slice(0, code.length), regions)) return none;
  }
  const hex = input.slice(code.length);
  const ctor = (c.abi || []).find((x) => x.type === 'constructor');
  let decoded = null;
  if (ctor && ctor.inputs && ctor.inputs.length && hex) {
    try {
      const values = decodeParams(ctor.inputs, '0x' + hex);
      decoded = ctor.inputs.map((p, i) => ({ name: p.name, type: p.type, value: toPlain(values[i]) }));
    } catch {
      decoded = null;
    }
  }
  return { hex: hex ? '0x' + hex : null, decoded, found: true };
}

function toPlain(v) {
  if (typeof v === 'bigint') return v.toString();
  if (Array.isArray(v)) return v.map(toPlain);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toPlain(x)]));
  return v;
}

function licenseOf(source) {
  const m = /SPDX-License-Identifier:\s*([^\s*]+)/.exec(source || '');
  return m ? m[1] : null;
}

module.exports = {
  createVerifier, stripMetadata, compareRuntime, toPlain,
  // exported for the tests
  constructorArgs, findEnvelopes, hashRegions, metadataHashRegions, maskedEqual, refsOf,
};
