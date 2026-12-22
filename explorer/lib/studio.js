'use strict';
// OysBio Studio (app.oys.bio/create): people deploy a token, an NFT collection or a token lock from their
// own wallet with one of three fixed templates (contracts/src/studio). This module verifies such a
// deployment without a sign-in: the contract's creation transaction must start with a template's exact
// creation code, so its source is known; the rest of the input are the constructor arguments. It also lists
// what an address created with the Studio.
const fs = require('fs');
const path = require('path');
const { decodeAbiParameters } = require('viem');

const VERIFIED_BY = 'OysBio Studio';

function toPlain(v) {
  if (typeof v === 'bigint') return v.toString();
  if (Array.isArray(v)) return v.map(toPlain);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toPlain(x)]));
  return v;
}

function createStudio({ db, Q, rpc, rateLimit, readJson, httpError, log, file = path.join(__dirname, 'studio-sources.json') }) {
  let T = null;
  try {
    T = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    T = null;
  }
  // Each template by its contract name; earlier templates (`earlier`, e.g. the token lock before SC2 of 22 December 2026)
  // are kept under their own id with `contractName`, so contracts made with them stay verifiable. Longest code first, so
  // the match is never a shorter code that happens to be a prefix.
  const list = T
    ? Object.entries(T.templates)
        .map(([id, t]) => ({ ...t, id, name: t.contractName || id, code: t.bytecode.slice(2).toLowerCase() }))
        .sort((a, b) => b.code.length - a.code.length)
    : [];
  const current = list.filter((t) => !t.earlier);
  const created = db.prepare(`SELECT t.contract AS address, t.hash, t.block, t.ts, c.name
    FROM txs t JOIN contracts c ON c.address = t.contract
    WHERE t.sender = ? AND t.contract IS NOT NULL AND c.verified_by = ? ORDER BY t.block DESC LIMIT 200`);

  const recentRows = db.prepare('SELECT address, name, constructor_decoded, verified_at FROM contracts WHERE verified_by = ? ORDER BY verified_at DESC LIMIT 8');
  const countRow = db.prepare('SELECT COUNT(*) AS n FROM contracts WHERE verified_by = ?');
  const keyOf = (name) => {
    const t = current.find((x) => x.name === name);
    return t ? t.key : name === 'OysBioStudioNFT' ? 'nft' : null;
  };
  // A collection's own picture, when its contractURI is on-chain JSON with a small data: image.
  function coverOf(args) {
    const uri = String(args.contractURI_ || '');
    const m = /^data:application\/json[^,]*,(.*)$/s.exec(uri);
    if (!m) return null;
    try {
      const j = JSON.parse(decodeURIComponent(m[1]));
      return typeof j.image === 'string' && /^data:image\/(png|jpeg|webp|gif);base64,/.test(j.image) && j.image.length <= 16000 ? j.image : null;
    } catch {
      return null;
    }
  }

  // What the home page shows: how many contracts the Studio made here and the latest few.
  function info() {
    const recent = T ? recentRows.all(VERIFIED_BY).map((r) => {
      let args = {};
      try {
        args = Object.fromEntries((JSON.parse(r.constructor_decoded || '[]') || []).map((a) => [a.name, a.value]));
      } catch {
      }
      const template = keyOf(r.name);
      return { address: r.address, template, name: args.name_ || null, symbol: args.symbol_ || null, image: template === 'nft' || template === 'token' ? coverOf(args) : null, ts: r.verified_at };
    }) : [];
    return { enabled: !!T, compiler: T ? T.compiler : null, templates: current.map((t) => ({ key: t.key, name: t.name })), count: T ? countRow.get(VERIFIED_BY).n : 0, recent };
  }

  async function apiVerify(req) {
    if (!T) throw httpError(503, 'The Studio templates are not installed on this explorer.');
    rateLimit(req, 'studio-verify', 60, 3600);
    const body = await readJson(req);
    const address = String(body.address || '').toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(address)) throw httpError(400, 'Enter the contract address (0x followed by 40 hex characters).');
    const existing = Q.contract.get(address);
    if (existing && existing.match === 'exact') return { ok: true, address, name: existing.name, match: 'exact', already: true };
    const c = Q.creator.get(address);
    if (!c) throw httpError(404, 'The explorer has not seen this contract being created yet. Try again in a few seconds.');
    const code = await rpc('eth_getCode', [address, 'latest']);
    if (!code || code === '0x') throw httpError(400, 'There is no contract at this address.');
    const tx = await rpc('eth_getTransactionByHash', [c.hash]);
    const input = String((tx && tx.input) || '').slice(2).toLowerCase();
    if (!tx || tx.to) throw httpError(400, 'This contract was not created directly by a transaction, so it is not a Studio contract.');
    const t = list.find((x) => input.startsWith(x.code));
    if (!t) throw httpError(400, 'This contract was not made with an OysBio Studio template. Verify it on the explorer with its source.');
    const args = input.slice(t.code.length);
    const ctor = t.abi.find((x) => x.type === 'constructor');
    let decoded = null;
    try {
      const values = decodeAbiParameters(ctor.inputs, '0x' + args);
      decoded = ctor.inputs.map((p, i) => ({ name: p.name, type: p.type, value: toPlain(values[i]) }));
    } catch {
      throw httpError(400, 'The constructor arguments of this contract do not decode for its template.');
    }
    const s = T.settings;
    Q.saveContract.run(address, t.name, t.file, T.compiler, s.optimizer.enabled ? 1 : 0, s.optimizer.enabled ? s.optimizer.runs : null, s.evmVersion, 0,
      'exact', JSON.stringify(t.abi), JSON.stringify(t.sources), JSON.stringify({ optimizer: s.optimizer, evmVersion: s.evmVersion }),
      args ? '0x' + args : null, JSON.stringify(decoded), 'MIT', VERIFIED_BY, Math.floor(Date.now() / 1000));
    log(`Studio: ${address} verified automatically as ${t.name}`);
    return { ok: true, address, name: t.name, template: t.key, match: 'exact' };
  }

  function apiCreated(params) {
    const by = String(params.get('by') || '').toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(by)) throw httpError(400, 'Give the creator address (?by=0x...).');
    const key = Object.fromEntries(list.map((t) => [t.name, t.key]));
    return {
      creator: by,
      contracts: created.all(by, VERIFIED_BY).map((r) => ({ address: r.address, template: key[r.name] || null, name: r.name, tx: r.hash, block: r.block, ts: r.ts })),
    };
  }

  return { info, apiVerify, apiCreated, VERIFIED_BY };
}

module.exports = { createStudio };
