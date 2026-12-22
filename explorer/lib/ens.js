'use strict';
// ENS names (2 December 2026), as other EVM explorers show them:
// the primary ENS name an address chose on Ethereum is shown next to it on OysBio Chain (for a key-held address the
// same key controls the same address on every EVM chain; a contract wallet such as a Safe does not, so a contract is
// marked when a name is resolved), and a name such as vitalik.eth can be searched. Read on Ethereum Mainnet through ENS's
// Universal Resolver, which only returns a primary name that resolves back to the same address. Answers are kept in
// memory (a name a day, "no name" six hours), lookups run a few at a time with a limit for all visitors together, so
// the public Ethereum RPC is not flooded through this server. Nothing is stored on disk.
const { createPublicClient, http } = require('viem');
const { mainnet } = require('viem/chains');
const { normalize } = require('viem/ens');
const ASSETS = require('../web/src/lib/market-assets.json');

const RE_ADDR = /^0x[0-9a-f]{40}$/;
const HIT_MS = 24 * 3600 * 1000;
const MISS_MS = 6 * 3600 * 1000;
const MAX_CACHE = 20000;
const PARALLEL = 6;
const MAX_LOOKUPS_PER_MIN = 600;
const ENS_CONTRACT_NOTE = 'This ENS name points to a contract on Ethereum (such as a Safe or a smart account). The same address on OysBio Chain may not exist or may not be controlled the same way. Do not send funds here because of the ENS name.';

// CCIP-Read (EIP-3668): a name resolved off-chain makes the explorer fetch a URL that the name's owner chose. Without a
// guard that URL may point at this server or its private network (127.0.0.1, 10.x, 169.254.169.254). Only public https
// hosts, through the NFT media guard (pinned DNS, private and own addresses refused, redirects checked again), GET
// gateways only, small answers (audit 3 Dec 2026, E3).
async function ccipRequest({ data, sender, urls }) {
  const { fetchChecked } = require('./nftmedia.js');
  let last = new Error('no gateway this explorer may call');
  for (const u of urls || []) {
    if (typeof u !== 'string' || !u.includes('{data}')) continue;
    const url = u.replace('{sender}', String(sender).toLowerCase()).replace('{data}', data);
    try {
      const r = await fetchChecked(url, { maxBytes: 64 * 1024, accept: 'application/json' });
      const j = JSON.parse(r.body.toString('utf8'));
      if (j && typeof j.data === 'string' && /^0x([0-9a-fA-F]{2})*$/.test(j.data)) return j.data;
      last = new Error('the gateway answer has no data');
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

function createEns({ rpcUrl = (ASSETS.chains.find((c) => c.key === 'ethereum') || {}).rpc, client, now = Date.now, log = () => {} } = {}) {
  const eth = client || createPublicClient({ chain: mainnet, transport: http(rpcUrl, { timeout: 8000, retryCount: 1 }), ccipRead: { request: ccipRequest } });
  const names = new Map(); // address -> { at, name }
  const addrs = new Map(); // name -> { at, address }
  const budget = { start: 0, n: 0 };
  const inflight = new Map();
  const fresh = (e) => e && now() - e.at < (e.name || e.address ? HIT_MS : MISS_MS);
  const put = (m, k, v) => { m.delete(k); m.set(k, v); while (m.size > MAX_CACHE) m.delete(m.keys().next().value); };
  const spend = () => {
    const t = now();
    if (t - budget.start >= 60000) { budget.start = t; budget.n = 0; }
    if (budget.n >= MAX_LOOKUPS_PER_MIN) return false;
    budget.n++;
    return true;
  };

  async function reverse(a) {
    const hit = names.get(a);
    if (fresh(hit)) return hit.name;
    if (inflight.has(a)) return inflight.get(a);
    if (!spend()) return hit ? hit.name : null;
    const p = (async () => {
      try {
        const n = await eth.getEnsName({ address: a });
        // only a name already in ENS normal form (ENSIP-15): no mixed scripts, invisible or look-alike characters
        let name = typeof n === 'string' && n.length <= 255 ? n : null;
        try { if (name && normalize(name) !== name) name = null; } catch { name = null; }
        put(names, a, { at: now(), name });
        if (name) put(addrs, name, { at: now(), address: a });
        return name;
      } catch (e) {
        log(`ENS: reverse lookup failed (${(e.shortMessage || e.message || '').slice(0, 120)})`);
        return hit ? hit.name : null;
      } finally {
        inflight.delete(a);
      }
    })();
    inflight.set(a, p);
    return p;
  }

  // names of up to 50 addresses (lowercase 0x addresses), a few lookups at a time
  async function apiNames(params) {
    const list = [...new Set(String((params && params.get('addresses')) || '').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean))];
    if (!list.length) return { names: {} };
    if (list.length > 50) { const e = new Error('Ask for at most 50 addresses at once.'); e.status = 400; throw e; }
    for (const a of list) if (!RE_ADDR.test(a)) { const e = new Error('addresses must be 0x addresses separated by commas.'); e.status = 400; throw e; }
    const out = {};
    let i = 0;
    const worker = async () => { while (i < list.length) { const a = list[i++]; out[a] = await reverse(a); } };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, list.length) }, worker));
    return { names: out };
  }

  // the address of an ENS name, or null; throws 400 for a name ENS cannot hold
  async function resolve(raw) {
    let name;
    try {
      name = normalize(String(raw || '').trim());
    } catch {
      const e = new Error('That is not a valid ENS name.'); e.status = 400; throw e;
    }
    if (!name.includes('.') || name.length > 255) { const e = new Error('That is not a valid ENS name.'); e.status = 400; throw e; }
    const hit = addrs.get(name);
    if (fresh(hit)) {
      if (hit.address && hit.contract === undefined && spend()) {
        const c = await contractAt(hit.address);
        if (c !== null) hit.contract = c;
      }
      return view(name, hit.address, hit.contract);
    }
    if (!spend()) return view(name, hit ? hit.address : null, hit && hit.contract);
    try {
      const a = await eth.getEnsAddress({ name });
      const address = typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a) && !/^0x0{40}$/.test(a) ? a.toLowerCase() : null;
      const c = address ? await contractAt(address) : null;
      put(addrs, name, { at: now(), address, ...(c === null ? {} : { contract: c }) });
      return view(name, address, c);
    } catch (e) {
      log(`ENS: resolve failed (${(e.shortMessage || e.message || '').slice(0, 120)})`);
      return view(name, hit ? hit.address : null, hit && hit.contract);
    }
  }

  // An ENS name points to an address on Ethereum. A plain key-held address is the same key on OysBio Chain; a contract
  // (a Safe, a smart account) is not: its address here may be empty or held by someone else. So a contract is marked and
  // the answer says so; ENS is only used to find a page, never to pick where funds go (continuous audit 22 Dec 2026, F5).
  async function contractAt(address) {
    const get = eth.getCode || eth.getBytecode;
    if (typeof get !== 'function') return null;
    try {
      const code = await get.call(eth, { address });
      return typeof code === 'string' && /^0x[0-9a-fA-F]+$/.test(code) && code.length > 2;
    } catch (e) {
      log(`ENS: code check failed (${(e.shortMessage || e.message || '').slice(0, 120)})`);
      return null;
    }
  }
  const view = (name, address, contract) => (address && contract === true ? { name, address, contract: true, note: ENS_CONTRACT_NOTE } : { name, address });

  async function apiResolve(params) {
    const r = await resolve(params && params.get('name'));
    if (!r.address) { const e = new Error(`${r.name} does not point to an address on Ethereum.`); e.status = 404; throw e; }
    return r;
  }

  const looksLikeName = (q) => /^[^\s/?#]{1,250}\.[^\s/?#.]{2,}$/u.test(String(q || '').trim()) && !/^0x[0-9a-fA-F]*$/.test(String(q).trim());

  return { apiNames, apiResolve, resolve, reverse, looksLikeName };
}

module.exports = { ccipRequest, createEns, ENS_CONTRACT_NOTE };
