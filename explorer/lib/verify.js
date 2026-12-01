'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Worker } = require('node:worker_threads');
const { decodeAbiParameters } = require('viem');

const BIN_URL = 'https://binaries.soliditylang.org/bin/';
const COMPILE_TIMEOUT_MS = 180000;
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

function createVerifier({ dataDir, log = () => {} }) {
  const solcDir = path.join(dataDir, 'solc');
  fs.mkdirSync(solcDir, { recursive: true });
  let listCache = { at: 0, list: null };
  let queue = Promise.resolve();
  let waiting = 0;
  const maxWaiting = Number(process.env.VERIFY_MAX_WAITING) || 8;

  async function solcList() {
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
    if (!build) throw verifyError(`Unknown compiler version ${version}.`);
    const file = path.join(solcDir, path.basename(build.path));
    const want = String(build.sha256 || '').replace(/^0x/, '');
    const ok = (buf) => !want || crypto.createHash('sha256').update(buf).digest('hex') === want;
    if (fs.existsSync(file) && ok(fs.readFileSync(file))) return file;
    log(`Mengunduh compiler ${version} ...`);
    const r = await fetchRetry(BIN_URL + build.path, 120000);
    if (!r.ok) throw Object.assign(new Error(`Could not download solc ${version} (HTTP ${r.status}).`), { status: 503 });
    const buf = Buffer.from(await r.arrayBuffer());
    if (!ok(buf)) throw Object.assign(new Error(`Downloaded solc ${version} failed its checksum.`), { status: 503 });
    fs.writeFileSync(file + '.tmp', buf);
    fs.renameSync(file + '.tmp', file);
    return file;
  }

  function compile(soljson, input) {
    return new Promise((resolve, reject) => {
      const w = new Worker(path.join(__dirname, 'compile-worker.js'), {
        workerData: { soljson, input: JSON.stringify(input) },
        resourceLimits: { maxOldGenerationSizeMb: 2048 },
      });
      const timer = setTimeout(() => {
        w.terminate();
        reject(verifyError(`Compilation took longer than ${COMPILE_TIMEOUT_MS / 1000} s and was stopped.`));
      }, COMPILE_TIMEOUT_MS);
      w.once('message', (m) => {
        clearTimeout(timer);
        w.terminate();
        if (m.error) reject(verifyError('Compiler crashed: ' + m.error));
        else resolve(JSON.parse(m.output));
      });
      w.once('error', (e) => {
        clearTimeout(timer);
        reject(verifyError('Compiler crashed: ' + e.message));
      });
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
        '*': ['abi', 'metadata', 'evm.bytecode.object', 'evm.bytecode.linkReferences',
          'evm.deployedBytecode.object', 'evm.deployedBytecode.linkReferences', 'evm.deployedBytecode.immutableReferences'],
      },
    };
    return { language: 'Solidity', sources, settings };
  }

  function verify(args) {
    if (waiting >= maxWaiting) {
      return Promise.reject(Object.assign(new Error('The verifier is busy with other contracts. Try again in a minute.'), { status: 503 }));
    }
    waiting++;
    const run = queue.then(() => verifyNow(args)).finally(() => {
      waiting--;
    });
    queue = run.catch(() => {});
    return run;
  }

  async function verifyNow({ address, code, creationInput, request }) {
    if (!code || code === '0x') throw verifyError('There is no contract at this address.');
    const input = buildInput(request);
    const soljson = await soljsonPath(String(request.compilerVersion || ''));
    const started = Date.now();
    const out = await compile(soljson, input);
    const errors = (out.errors || []).filter((e) => e.severity === 'error');
    if (errors.length) {
      throw verifyError('Compilation failed:\n' + errors.slice(0, 5).map((e) => e.formattedMessage || e.message).join('\n'));
    }
    const onchain = code.slice(2).toLowerCase();
    const wanted = String(request.contractName || '').trim();
    const tried = [];
    for (const [file, contracts] of Object.entries(out.contracts || {})) {
      for (const [name, c] of Object.entries(contracts)) {
        if (wanted && wanted !== name && wanted !== `${file}:${name}`) continue;
        const deployed = c.evm && c.evm.deployedBytecode;
        if (!deployed || !deployed.object) continue;
        tried.push(`${file}:${name} (${deployed.object.length / 2} bytes)`);
        const match = compareRuntime(deployed, onchain);
        if (!match) continue;
        const ctor = constructorArgs(c, creationInput);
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

  return { versions, verify, buildInput, queued: () => waiting };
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

function compareRuntime(deployed, onchainHex) {
  let compiled = deployed.object.toLowerCase();
  let chain = onchainHex;
  if (compiled.length !== chain.length) {
    if (stripMetadata(compiled).length !== stripMetadata(chain).length) return null;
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
  if (compiled === chain) return 'exact';
  const a = stripMetadata(compiled);
  const b = stripMetadata(chain);
  if (a.length > 0 && a === b) return 'partial';
  return null;
}

function constructorArgs(c, creationInput) {
  const none = { hex: null, decoded: null };
  const creation = c.evm && c.evm.bytecode && c.evm.bytecode.object;
  if (!creation || !creationInput || creationInput.length < 2) return none;
  let input = creationInput.slice(2).toLowerCase();
  let code = creation.toLowerCase();
  for (const file of Object.values(c.evm.bytecode.linkReferences || {})) {
    for (const refs of Object.values(file)) {
      for (const r of refs) code = splice(code, r.start, r.length, input.slice(r.start * 2, (r.start + r.length) * 2));
    }
  }
  const prefix = stripMetadata(code);
  if (input.length < code.length || input.slice(0, prefix.length) !== prefix) return none;
  const hex = input.slice(code.length);
  const ctor = (c.abi || []).find((x) => x.type === 'constructor');
  let decoded = null;
  if (ctor && ctor.inputs && ctor.inputs.length && hex) {
    try {
      const values = decodeAbiParameters(ctor.inputs, '0x' + hex);
      decoded = ctor.inputs.map((p, i) => ({ name: p.name, type: p.type, value: toPlain(values[i]) }));
    } catch {
      decoded = null;
    }
  }
  return { hex: hex ? '0x' + hex : null, decoded };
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

module.exports = { createVerifier, stripMetadata, compareRuntime, toPlain };
