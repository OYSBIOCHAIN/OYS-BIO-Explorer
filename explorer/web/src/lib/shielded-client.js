// Private transactions version 2, on the side of the page: what the page takes from the service only after checking it against
// what a quorum of the validators signed, the notes of a wallet read from the public feed, and the plan of an order. The format of everything is in
// shielded-core.js; the service is shielded/service (DESIGN.md). Nothing here keeps anything outside the memory of the tab (the page itself
// keeps two things in the browser: the number and time of the last step it has seen, and a new disclosure key the user has accepted).
//
//   - the state the page shows is a step that a quorum of the validators signed (their addresses are built into the page);
//   - every page of the feed and of the list of private addresses is checked against the chains in that state before it is used;
//   - the keys come from one signature of a fixed text, asked for twice before anything is registered or added (review F1);
//   - the private address of a 0x address comes from the list, with the signature of its owner: a server cannot swap it;
//   - the page asks for no note and no path: it reads the whole feed, so the service does not learn which notes are whose.
import * as c from './shielded-core.js';
import { NETWORKS, GWEI, formatAmount, keccak, signerOf, useNetwork } from './private-tx-core.js';

// The network of this page: the Testnet until useChain names another one, once, before anything is read or signed.
export let CHAIN = 69798;
export let NETWORK = NETWORKS[CHAIN]; // the validators that sign, how many must, and the vault
export function useChain(chainId) { NETWORK = useNetwork(chainId); CHAIN = chainId; return NETWORK; }
export const offered = (chainId) => !!NETWORKS[chainId];
export const ONE = 10n ** 18n; // wei of one OYS
export const toWei = (gwei) => BigInt(gwei) * GWEI;
export const toGwei = (wei) => (wei === null || wei % GWEI ? null : wei / GWEI);
export const show = (gwei) => formatAmount(toWei(gwei)).replace(/^(\d+)/, (i) => i.replace(/\B(?=(\d{3})+(?!\d))/g, ','));
const fault = (code, message, more = {}) => Object.assign(new Error(message), { code, ...more });

// ---- the words the page uses for what this is and what it is not (SPEC section 14, review-crypto.md F3) ----
export const TEXTS = {
  privacy: 'Private from the public, the explorer and the validators. Not anonymous: an offline disclosure key can open a single transfer when the law requires it.',
  audit: 'Audited internally; an external audit will be commissioned once funding is available.',
  setup: 'The second phase of the trusted setup of the circuits was made by OysBio alone, without a contribution from outside, so you trust OysBio not to have kept its secret parts.',
  setupHow: 'It had three contributions, made on different servers of OysBio, and after them a public beacon: the hash of an Ethereum Mainnet block that was announced before the last contribution.',
  holders: 'Its secret is made of two halves. On the Testnet OysBio keeps both, apart from each other and never on a server. Opening one transfer needs both, and each opening is written into a log that can be shown to an auditor. No validator and no web server holds it.',
  optional: 'This is an optional service next to the chain. OYS itself stays a transparent coin, and every transaction on the chain is public. Nobody uses the service unless they open it.',
  key: 'Your wallet signs one fixed text that names app.oys.bio. Whoever has that signature can spend your private balance: sign it only on app.oys.bio.',
};
// The same on the Mainnet, where it is a trial with real coins. end: the last day for deposits, from the contract of the vault.
// Since 23 December 2026 the contract holds 1 January 2100 (Treasury, on the owner's decision of 17 December 2026: the trial ends only when the
// owner orders it), so the page shows `open`. `text` is only for a contract that names an end that comes soon.
export const trial = {
  title: 'A trial with real coins, optional and limited.',
  // out: nine days after the end of the deposits. A full vault needs about 15 days to empty (the steady rate is 12.5% of holdings a day, at least 5,000 OYS).
  text: ({ most, end, out }) => `The vault holds at most ${most} OYS of everybody together. Deposits end on ${end}. Withdraw by ${out}: emptying a full vault takes about 15 days, and the trial is closed at the end of that month. Use small amounts.`,
  // the contract names no end that comes soon
  open: ({ most }) => `The vault holds at most ${most} OYS of everybody together. The trial has no fixed end: it is announced on oys.bio/announcements before deposits stop, and withdrawing goes on after that. Use small amounts.`,
  holders: 'Its secret is made of two halves. OysBio keeps both, apart from each other and never on a server. Opening one transfer needs both, and each opening is written into a log that can be shown to an auditor. No validator and no web server holds it.',
  vault: 'The coins lie in a public contract. They leave it only with the signatures of all validators, within a limit for every 24 hours, and one validator alone can stop it for a while. Its rules, also which servers sign, can be changed only by the OysBio Treasury, 48 hours after everybody could see the change.',
  closed: 'Did you hold a private balance here before? It is not lost: the ledger, its keys and the coins in the vault are kept. When it can be withdrawn is announced on oys.bio/announcements.',
  region: 'Private transfers are not offered in your country, or your country cannot be told. Nothing can be added or sent from here. If you already hold a private balance, open it and withdraw.',
  ended: 'The trial of private transfers on OysBio Chain is over. Nothing can be added or sent any more. If you hold a private balance, open it and withdraw.',
};
export const SETUP_TRANSCRIPT = 'https://docs.oys.bio/downloads/shielded-setup/transcript.json'; // published with the real keys

// ---- what the validators sign (the same as shielded/ledger/statement.js; a test compares the two) ----
export const ZERO = `0x${'00'.repeat(32)}`;
export const canonical = (v) => {
  if (Array.isArray(v)) return `[${v.map(canonical).join()}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join()}}`;
  if (v === undefined || typeof v === 'bigint' || (typeof v === 'number' && !Number.isSafeInteger(v))) throw new Error('not a canonical value');
  return JSON.stringify(v);
};
const sha = (...parts) => c.pageDigest(c.concat(...parts));
const b32 = (h) => c.fromHex(h, 32);
export const stateOf = (statement) => sha('OysBio shielded state v1\n', canonical(statement));
export const headOf = (chainId, { seq, at, prev, op, state }) => keccak('\x19OysBio shielded step v1\n', c.num(chainId, 32), c.fromHex(c.VAULT, 20), c.num(seq, 8), c.num(at, 8), b32(prev), b32(op), b32(state));
export const feedChain = (chain, { number, digest, root }) => sha(b32(chain), c.num(number, 4), b32(digest), b32(root));
export const listChain = (chain, { number, digest }) => sha(b32(chain), c.num(number, 4), b32(digest));
export const openChain = (chain, bytes) => sha(b32(chain), bytes);
export const hex32 = (v) => c.toHex(c.num(v, 32));

// The disclosure keys that OysBio has announced. A quorum of the validators can name another one, and whoever holds its secret could read later transfers,
// so a page does not seal anything to a key it does not know before the user has said so (audit of 20 December 2026, F1).
export const KNOWN_KEYS = { 69797: ['0x10798e915dbc11659827d51f98b297f961293ef1a0b4532c569d58c16c0240961b3bf3d15a65755fa5f1a513fe451958ea789e303496c911e6ec7f16b0bdfb9e'], 69798: ['0x24862728483669e197e073079acfc33a74a82b732eb6dbc48589dfc88b1f42c82cc4ef410d108c91fbb6210c445d2298ba43d2fa2f5c708dd72aabe31d71c6a0'] };
// The chain gives a step at least every 1,000 blocks (about 50 minutes). An older state is not used to send (F4).
export const STALE = 3 * 3600;
// The time until which an order is valid: what the service asks for, but never above the rule (F3).
export const validFor = (asked) => Math.min(Number.isSafeInteger(asked) && asked > 0 ? asked : 600, c.LIMITS.maxValid - 60);

const NOT_SIGNED = 'What the service sent is not signed by the validators. Nothing was read from it, and nothing can be sent.';
// /statement: { step: { seq, at, prev, op, state, head, signatures }, statement }. Returns the statement with the head and who signed it.
export function checkStatement(answer, { chainId = CHAIN, network = NETWORK } = {}) {
  const step = answer?.step, s = answer?.statement;
  try {
    if (!step || !s || typeof s !== 'object' || s.v !== 1 || s.chainId !== chainId || step.seq !== s.seq || step.at !== s.at) throw new Error();
    if (step.state !== stateOf(s) || step.head !== headOf(chainId, step)) throw new Error();
  } catch { throw fault('statement', NOT_SIGNED); }
  const signers = Object.entries(step.signatures ?? {}).filter(([a, sig]) => network.attestors.includes(a) && typeof sig === 'string' && signerOf(step.head, sig) === a).map(([a]) => a);
  if (signers.length < network.threshold) throw fault('statement', NOT_SIGNED);
  return { ...s, head: step.head, signers };
}

// ---- the anchor contract (contracts/src/OysBioShieldedAnchor.sol, round 5 of the audit) ----
// One line of the finished steps on the chain, with one head for each place, for good. The page takes a state only when the chain has the same
// head at its place in a final block: a service that shows two books can have one of them there at most (OYS-573), and a step there never goes
// away again (OYS-587). null: no contract on that network yet; the page goes by the signatures alone then, as before.
export const ANCHORS = { 69798: '0x0635133c12fbfe215da53fdc37afa4e1c8616aee', 69797: '0x5be375ec24c660085100de723fda465ece66bbdc' }; // chain/testnet/contracts.json and chain/mainnet/contracts.json OysBioShieldedAnchor
const SELECT = { headAt: keccak('headAt(uint256)').slice(2, 10), last: keccak('last()').slice(2, 10) };
const ZERO32 = '0x' + '00'.repeat(32);
const NOT_ON_CHAIN = 'The private service shows a state that is not the one on the chain. Nothing was read from it, and nothing can be sent. Please tell OysBio.';
const OLDER = 'The private service shows an older state than the one on the chain. Nothing can be sent from here. Load the page again in a few minutes.';
// a JSON-RPC call to a node: the public one of the network, built into the page (private-tx-core.js NETWORKS), never one the service names
export async function rpcAt(url, method, params, { fetch = globalThis.fetch.bind(globalThis) } = {}) {
  const r = await fetch(url, { method: 'POST', credentials: 'omit', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(10_000) });
  const j = await r.json();
  if (!r.ok || j.error) throw new Error('rpc');
  return j.result;
}
// state: what checkStatement returned. 'ok', or 'pending' while its step is on its way to the chain (seconds); a fault 'statement' when the chain
// has another head at that place, or the place lies before the start of the line; 'busy' when the chain cannot be read.
export async function checkAnchor(state, { chainId = CHAIN, anchor = ANCHORS[chainId], call = (m, p) => rpcAt(NETWORKS[chainId].rpc, m, p) } = {}) {
  if (!anchor) return 'ok';
  const read = async (data) => {
    let r = null;
    try { r = await call('eth_call', [{ to: anchor, data: '0x' + data }, 'finalized']); } catch { /* below */ }
    if (typeof r !== 'string' || !/^0x([0-9a-fA-F]{64})+$/.test(r)) throw fault('busy', 'The chain cannot be read right now, so the state of the private service cannot be checked. Try again in a moment.');
    return r.toLowerCase();
  };
  const there = (await read(SELECT.headAt + BigInt(state.seq).toString(16).padStart(64, '0'))).slice(0, 66);
  if (there === state.head) return 'ok';
  if (there !== ZERO32) throw fault('statement', NOT_ON_CHAIN);
  if (BigInt((await read(SELECT.last)).slice(0, 66)) >= BigInt(state.seq)) throw fault('statement', OLDER); // before the first place of the line
  return 'pending';
}

// ---- the feed: every entry of the book, page by page; a full page never changes ----
const SIZE = { 1: c.ENTRY_BYTES.S, 2: c.ENTRY_BYTES.L, 3: c.ENTRY_BYTES.note, 4: c.ENTRY_BYTES.claim };
const HEAD = 11;
// the bytes of each entry of a page, as the validators chain them
export function entryBytes(bytes) {
  const out = [];
  for (let o = HEAD; o < bytes.length;) { const n = SIZE[bytes[o]]; if (!n || o + n > bytes.length) throw fault('feed', 'A page of the feed cannot be read.'); out.push(bytes.subarray(o, o + n)); o += n; }
  return out;
}
const WRONG_FEED = 'The transfers that the service sent do not match what the validators signed. Nothing was read from them. Try again later.';
// Two readings at the same time would mix what they add to the same object: the second one begins when the first one is done.
const inTurn = (o, f) => { const p = (o.turn ?? Promise.resolve()).then(f); o.turn = p.catch(() => {}); return p; };
export class Feed {
  constructor(chainId = CHAIN) { Object.assign(this, { chainId, turn: null }); this.forget(); }
  forget() { Object.assign(this, { full: [], open: null, tree: null, rows: new Map(), signed: null }); }
  // Reads what is new up to the signed statement s. get(n) -> the bytes of page n. onPage(done, all) tells how far it is.
  update(s, get, onPage = () => {}) { return inTurn(this, () => this.read(s, get, onPage)); }
  async read(s, get, onPage) {
    const want = s.feed.pages, was = this.signed;
    // The same entries as last time: nothing to fetch and nothing to work out again (the page asks every few seconds).
    if (was && was.pages === want && was.chain === s.feed.chain && was.open === s.feed.open && was.root === s.tree.root && was.size === s.tree.size) return this;
    try {
      const full = this.full.slice();
      if (full.length > want) throw new Error('fewer pages than before');
      for (let n = full.length; n < want; n++) {
        const bytes = await get(n);
        const page = c.decodePage(bytes, { chainId: this.chainId, number: n });
        const leaves = c.pageLeaves(page);
        full.push({ number: n, digest: c.pageDigest(bytes), root: hex32(c.pageRoot(leaves)), page, leaves });
        onPage(n + 1, want + 1);
      }
      let chain = ZERO;
      for (const p of full) chain = feedChain(chain, p);
      if (chain !== s.feed.chain) throw new Error('the chain of the full pages');
      const bytes = await get(want);
      const page = c.decodePage(bytes, { chainId: this.chainId, number: want });
      // a step can become final between the signed state and this page: the entries that s does not hold yet are left for the next time
      const list = [...entryBytes(bytes)];
      let open = ZERO, held = 0, same = 0; // same: how many entries the tree holds from last time
      while (open !== s.feed.open && held < list.length) { open = openChain(open, list[held++]); if (was && was.pages === want && open === was.open) same = held; }
      if (open !== s.feed.open) throw new Error('the open page');
      page.entries = page.entries.slice(0, held);
      // a hash of the tree takes the device about a millisecond, so only new entries are added to it
      const tree = same ? this.tree : new c.Tree({ open: c.pageLeaves(page) });
      if (same) for (const e of page.entries.slice(same)) tree.append(e.shape ? e.cm : [e.cm]);
      else for (const p of full) tree.push(BigInt(p.root));
      if (hex32(tree.root()) !== s.tree.root || tree.size !== s.tree.size) throw new Error('the root of the tree');
      Object.assign(this, { full, open: page, tree, signed: { pages: want, chain, open, root: s.tree.root, size: s.tree.size } });
      onPage(want + 1, want + 1);
      return this;
    } catch (e) {
      if (e.code === 'offline' || e.status) throw e; // no answer: what was read and checked before stays
      this.forget(); // nothing of it is used again
      throw fault('feed', WRONG_FEED);
    }
  }
  get pages() { return [...this.full.map((p) => p.page), ...(this.open ? [this.open] : [])]; }
  get entries() { return this.full.reduce((n, p) => n + p.page.entries.length, 0) + (this.open?.entries.length ?? 0); }
  // the 32 hashes beside the way of a note up to the root
  path(pos) {
    const p = Math.floor(pos / c.PAGE);
    if (p >= this.full.length) return this.tree.path(pos);
    if (!this.rows.has(p)) this.rows.set(p, c.pageRows(this.full[p].leaves));
    return this.tree.path(pos, c.pathInPage(this.rows.get(p), pos % c.PAGE));
  }
}

// ---- the list of private addresses: who registered which keys, each signed by the owner of the 0x address ----
const WRONG_LIST = 'The list of private addresses that the service sent does not match what the validators signed. Try again later.';
// A signature is checked when somebody looks for an address, not for the whole list: one check takes a device 10 ms and more, and anybody can add
// registrations for nothing, so a long list would hold the page still at every reading (review of 16 December 2026, page finding 1). An entry
// never changes, so one answer for it is enough.
export class Directory {
  constructor(chainId = CHAIN) { Object.assign(this, { chainId, turn: null, looked: new Map() }); this.forget(); }
  forget() { Object.assign(this, { full: [], count: 0, signed: null, index: new Map(), newest: new Map() }); }
  update(s, get) { return inTurn(this, () => this.read(s, get)); }
  async read(s, get) {
    const { count } = s.registrations, whole = Math.floor(count / c.PAGE), R = c.REGISTRATION_BYTES, was = this.signed;
    if (was && was.count === count && was.chain === s.registrations.chain && was.open === s.registrations.open) return this;
    try {
      const full = this.full.slice();
      if (full.length > whole) throw new Error('fewer pages than before');
      for (let n = full.length; n < whole; n++) {
        const bytes = await get(n);
        if (bytes.length !== c.PAGE * R) throw new Error('a page of the list');
        full.push({ number: n, digest: c.pageDigest(bytes), bytes });
      }
      let chain = ZERO;
      for (const p of full) chain = listChain(chain, p);
      if (chain !== s.registrations.chain) throw new Error('the chain of the list');
      const rest = count % c.PAGE, last = rest ? await get(whole) : new Uint8Array(0);
      if (last.length < rest * R || last.length % R) throw new Error('the open page of the list');
      const bytes = last.subarray(0, rest * R); // more than that: registrations that s does not hold yet
      let open = ZERO;
      for (let o = 0; o < bytes.length; o += R) open = openChain(open, bytes.subarray(o, o + R));
      if (open !== s.registrations.open) throw new Error('the open page of the list');
      const add = (index, page) => { for (let o = 0; o < page.length; o += R) { const a = c.toHex(page.subarray(o, o + 20)), l = index.get(a), e = page.subarray(o, o + R); if (l) l.push(e); else index.set(a, [e]); } return index; };
      for (const p of full.slice(this.full.length)) add(this.index, p.bytes);
      Object.assign(this, { full, count, newest: add(new Map(), bytes), signed: { count, chain, open } });
      return this;
    } catch (e) {
      if (e.code === 'offline' || e.status) throw e;
      this.forget();
      throw fault('list', WRONG_LIST);
    }
  }
  // the newest good entry of the address: a server could add none that its owner did not sign
  find(address) {
    const a = String(address ?? '').toLowerCase();
    for (const list of [this.newest.get(a), this.index.get(a)]) for (let i = (list?.length ?? 0) - 1; i >= 0; i--) { const e = this.good(list[i]); if (e) return e; }
    return null;
  }
  good(bytes) {
    const id = c.toHex(bytes);
    if (!this.looked.has(id)) {
      let e = null;
      try { e = c.decodeRegistration(bytes); if (c.registrationProblem(e, this.chainId)) e = null; } catch { e = null; }
      this.looked.set(id, e);
    }
    return this.looked.get(id);
  }
}

// ---- the keys of a wallet, from one signature of the fixed text (shielded-core.js keyText), asked for twice the first time ----
export const sameKeys = (a, b) => a.pk === b.pk && c.toHex(a.E) === c.toHex(b.E) && c.toHex(a.F) === c.toHex(b.F);
export const LOOSE = 'This wallet cannot hold a private balance here. It signed the same text in two different ways, so the keys of this visit would not open what is paid to it later. Use a wallet with an ordinary key. Nothing was registered, and do not add coins with this wallet.';
// sign(text) -> signature. twice: ask for a second signature and compare (the first time, and whenever the keys do not fit the list).
export async function openKeys({ owner, sign, number = 1, twice = true, chainId = CHAIN }) {
  const text = c.keyText(owner, chainId, number);
  const keys = c.keysFrom({ owner, chainId, number, signature: await sign(text) });
  if (twice && !sameKeys(keys, c.keysFrom({ owner, chainId, number, signature: await sign(text) }))) throw fault('loose', LOOSE);
  return keys;
}

// ---- the registration: one EIP-712 signature, then a small calculation ----
// How much it takes is in /info (limits.workBits): about a second on a quiet day, and more, up to 64 times as much, on a day with many
// registrations (shielded/ledger/ledger.js workBitsFor). A service that asks for more than that would only keep the device busy.
export const MOST_WORK = 24;
const bitsOf = (b) => { if (!Number.isInteger(b) || b < 0 || b > MOST_WORK) throw fault('service', 'The private service asks for a calculation that this page does not know. Nothing was sent.'); return b; };
export const workBits = (info) => Math.max(bitsOf(info?.limits?.workBits ?? c.LIMITS.workBits), c.LIMITS.workBits);
export const longWork = (bits) => bits > c.LIMITS.workBits;
export const registrationEntry = (keys, time) => ({ owner: keys.owner, pk: keys.pk, E: keys.E, F: keys.F, number: keys.number, time });
// The calculation itself, in pieces, so that the page goes on in between: 8 bytes as 16 hexadecimal letters.
export async function calculate(hash, bits, { onProgress = () => {}, pause = () => new Promise((r) => setTimeout(r, 0)) } = {}) {
  const step = 20_000, expect = 2 ** bits;
  for (let from = 0; from < 2 ** 32; from += step) {
    const nonce = c.findWork(hash, from, step, bits);
    if (nonce) return c.toHex(nonce).slice(2);
    onProgress(Math.min(0.95, (from + step) / (2 * expect)));
    await pause();
  }
  throw new Error('The calculation did not finish.');
}
export const work = (entry, { chainId = CHAIN, bits = c.LIMITS.workBits, ...more } = {}) => calculate(c.registrationHash(entry, chainId), bits, more);
export const registrationBody = (entry, signature, nonce) => ({ entry: toBase64url(c.encodeRegistration({ ...entry, signature })), work: nonce });
export function toBase64url(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// ---- handing an order over ----
// While many orders wait, the service asks for a small calculation with each one (/info limits.orderWorkBits, or a refusal with the code "work"
// and the bits it needs now). It is done for the bytes of the same order: the proof stays. svc: service(); order: the encoded order as text.
// kept: what was calculated before ({ work }), for the same order sent again. onWork(part): while it calculates.
export const ORDER_TRIES = 3;
export async function sendOrder(svc, order, { bits = 0, kept = {}, onWork = () => {} } = {}) {
  const bytes = Uint8Array.from(atob(order.replace(/-/g, '+').replace(/_/g, '/')), (x) => x.charCodeAt(0));
  const calc = async (need) => {
    onWork(0);
    const { time } = await svc.get('/info'); // the hour goes by the clock of the service
    kept.work = await calculate(c.orderWorkHash(bytes, time), need, { onProgress: onWork });
  };
  if (!kept.work && bitsOf(bits)) await calc(bits);
  for (let n = 0; ; n++) {
    try { return await svc.post('/order', { order, ...(kept.work ? { work: kept.work } : {}) }); } catch (e) {
      if (e.code !== 'work') throw e;
      if (n === ORDER_TRIES) throw fault('busy', 'Many transfers wait right now. Try again in a minute.');
      await calc(bitsOf(e.bits));
    }
  }
}

// Refusals that settle an order for good: the service has looked at it and it is not in the ledger. Every other answer to an order that was sent
// before (a country, a pause, a web server) says nothing about the first try.
const SETTLED = new Set(['form', 'order', 'fee', 'proof', 'twice', 'spent', 'root', 'key', 'expired', 'contract', 'blocked', 'day', 'full']);
export const settled = (code, tries) => tries < 2 || SETTLED.has(code);

// ---- a balance of version 1, for a wallet without a private address: back to the same address on the chain, all of it, in public ----
// (With a private address nothing has to be asked: the servers turn the balance into a private note after the registration.)
// How much it is nobody is told before: the answer says only that the claim is in, and the withdrawal it became stands in the public list.
// Whether an address has one at all only the answer to its own signature says. fromV1: did the ledger take balances of version 1 over?
export const fromV1 = (info) => !!info?.claims;
export const claimBackText = (until, chainId = CHAIN) => c.claimText({ chainId, to: c.CLAIM_OUT, until });
export const claimBackBody = (from, until, signature) => ({ from, to: c.CLAIM_OUT, until, signature });
// list: of /withdrawals, the oldest first. not: orders this page knows as something else (a waiting amount). Returns gwei, or null when it
// is not in the list (it was paid already, or the balance was taken into a private note before).
export function claimedBack(list, owner, not = []) {
  const w = (list ?? []).findLast((x) => x.from === owner && x.to === owner && !not.includes(x.order));
  return w && /^[1-9]\d{0,18}$/.test(w.amount) ? BigInt(w.amount) : null;
}

// ---- the notes of a wallet: everything in the feed is read, full pages once ----
export class Wallet {
  constructor(keys) { Object.assign(this, { keys, turn: null, seen: null, done: [], known: new Map(), notes: [], unspent: [], sent: [], balance: 0n, claimed: false }); }
  scan(feed, onPage = () => {}) { return inTurn(this, () => this.look(feed, onPage)); }
  async look(feed, onPage) {
    const pages = feed.full, open = feed.open; // as they are now: the feed may go on while the secrets are worked out
    if (open === this.seen?.open && pages.length === this.done.length) return this;
    if (pages.length < this.done.length) Object.assign(this, { done: [], known: new Map(), seen: null }); // another feed: from the beginning
    for (let n = this.done.length; n < pages.length; n++) {
      const page = pages[n].page;
      this.done.push(this.read(page, this.known, await c.sharedSecrets(this.keys.x, c.pagePoints(page))));
      onPage(n + 1, pages.length + 1);
    }
    // the open page grows: what it held last time is not worked out again
    const known = new Map(this.known), points = c.pagePoints(open), old = this.seen?.open.number === open.number ? this.seen : { points: [], shared: [] };
    let same = 0;
    while (same < old.points.length && same < points.length && old.points[same].every((x, i) => x === points[same][i])) same++;
    const shared = [...old.shared.slice(0, same), ...(await c.sharedSecrets(this.keys.x, points.slice(same)))];
    const last = this.read(open, known, shared);
    this.seen = { open, points, shared };
    const all = [...this.done, last];
    const used = new Set(all.flatMap((r) => r.spent.map((n) => n.nf)));
    this.notes = all.flatMap((r) => r.notes);
    this.unspent = this.notes.filter((n) => !used.has(n.nf));
    this.sent = all.flatMap((r) => r.sent);
    this.claimed = all.some((r) => r.claimed); // what came from version 1 is here, also when it is nothing
    this.balance = this.unspent.reduce((s, n) => s + n.v, 0n);
    return this;
  }
  read(page, known, shared) {
    const r = c.scanPage(this.keys, page, known, shared);
    for (const s of r.sent) s.shape = page.entries.find((e) => e.first === s.first)?.shape ?? 'S';
    return r;
  }
}

// What the history shows, newest first. directory: to name a sender only when he registered the key that wrote the note.
// open: the withdrawals on their way ({ to, amount (gwei), at }), to tell which are paid. until: the list says nothing about younger ones (paid: null).
export function historyOf(wallet, directory, { chainId = CHAIN, open = [], until = Infinity } = {}) {
  const out = [];
  for (const n of wallet.notes) {
    if (n.change) continue;
    if (n.claim) out.push({ kind: 'claim', time: n.time, pos: n.pos, v: n.v, by: n.from.address === wallet.keys.owner ? null : n.from.address });
    else if (n.source === c.SOURCES.deposit) out.push({ kind: 'added', time: n.time, pos: n.pos, v: n.v, tx: n.ref });
    else if (n.source === c.SOURCES.waiting) out.push({ kind: 'waiting', time: n.time, pos: n.pos, v: n.v });
    else out.push({ kind: 'received', time: n.time, pos: n.pos, v: n.v, from: n.from && c.senderMatches(n.from, directory.find(n.from.address)) ? n.from.address : null, memo: n.memo });
  }
  for (const s of wallet.sent) {
    const fee = c.priceOf(s.shape, s.out, chainId, s.time), lines = (s.lines ?? []).map((l) => ({ id: String(l.pk), to: l.address ?? c.addressText({ pk: l.pk, E: l.E }, chainId), v: l.v, memo: l.memo }));
    const base = { time: s.time, pos: s.first, fee, lines };
    if (s.out > 0n) out.push({ ...base, kind: 'withdrawal', to: s.to, v: s.out, paid: open.some((w) => w.to === s.to && BigInt(w.amount) === s.out && w.at === s.time) ? false : s.time <= until ? true : null });
    else if (lines.length) out.push({ ...base, kind: 'sent', v: lines.reduce((t, l) => t + l.v, 0n) });
    else out.push({ ...base, kind: 'combined', v: 0n });
  }
  return out.sort((a, b) => b.time - a.time || b.pos - a.pos);
}

// ---- the plan of an order: which shape, which notes ----
export const MOST = c.SHAPES.L.nOut - 1; // receivers in one order
const clock = () => Math.floor(Date.now() / 1000);
export function plan(unspent, { pay = [], out = 0n, at = clock(), chainId = CHAIN } = {}) {
  if (pay.length > MOST) throw fault('many', `At most ${MOST} wallets in one send.`);
  const total = pay.reduce((t, p) => t + p.v, 0n) + out;
  const shapes = pay.length <= 1 ? ['S', 'L'] : ['L'];
  for (const shape of shapes) {
    const fee = c.priceOf(shape, out, chainId, at), spend = c.chooseNotes(unspent, total + fee, c.SHAPES[shape].nIn);
    if (spend) return { shape, spend, fee, total };
  }
  const have = unspent.reduce((t, n) => t + n.v, 0n);
  if (have < total + c.priceOf(shapes[0], out, chainId, at)) throw fault('balance', 'Not enough in your private balance, with the price of the transfer.');
  throw fault('pieces', 'Your private balance is in more pieces than one transfer can spend. Combine them first.');
}
// The most that one order to one receiver can move out of these notes: the two largest for the price of S, or the four largest for that of L.
export function mostAtOnce(unspent) {
  const down = unspent.map((n) => n.v).sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  const of = (shape) => down.slice(0, c.SHAPES[shape].nIn).reduce((t, v) => t + v, 0n) - c.LIMITS.price[shape];
  const [S, L] = [of('S'), of('L')], most = S > L ? S : L;
  return most > 0n ? most : 0n;
}
// The most that one withdrawal can pay out of these notes: what is left for the receiver after his part for the fee vault of the chain.
export function mostOut(unspent, { at = clock(), chainId = CHAIN } = {}) {
  const all = mostAtOnce(unspent), r = c.cutRule(chainId, at);
  if (!all || !r) return all;
  let out = (all * 10_000n) / (10_000n + r.per10000) + 1n;
  while (out + c.cutOf(out, chainId, at) > all) out -= 1n;
  return out;
}
// Up to four small notes into one, for the price of an order L (two into one for the price of S when there are only two or three).
export function planCombine(unspent) {
  const shape = unspent.length >= 4 ? 'L' : 'S', fee = c.LIMITS.price[shape];
  const spend = unspent.length >= 2 ? c.chooseNotes(unspent, fee, c.SHAPES[shape].nIn) : null;
  if (!spend || spend.length < 2) throw fault('pieces', 'There is nothing to combine.');
  return { shape, spend, fee, total: 0n };
}

// A private address is a point that has to be worked out from its text: once for each text, a list of a thousand is read again at every key press.
const decoded = new Map();
function addressOf(t, chainId) {
  const k = `${chainId}/${t}`;
  if (!decoded.has(k)) { const a = c.readAddress(t, chainId); if (decoded.size > 5000) decoded.clear(); decoded.set(k, a); }
  return decoded.get(k);
}
// A recipient as typed: a 0x address (found in the list) or a private address (oyst1…, on the Mainnet oys1…). Returns { pk, E, address } or throws a text.
export function recipient(text, directory, { self, chainId = CHAIN } = {}) {
  const t = String(text ?? '').trim();
  if (!t) throw fault('to', 'Enter an address.');
  const mine = `${c.NETWORKS[chainId].prefix}1`;
  if (/^oyst?1/i.test(t)) {
    if (!t.toLowerCase().startsWith(mine)) throw fault('to', `That private address belongs to another network. Here they start with ${mine}.`);
    const a = addressOf(t, chainId);
    if (self && a.pk === self.pk) throw fault('to', 'That is your own private address.');
    return { pk: a.pk, E: a.E, address: null };
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(t)) throw fault('to', `An address is 0x followed by 40 characters, or a private address that starts with ${mine}.`);
  const a = t.toLowerCase();
  if (self && a === self.owner) throw fault('to', 'That is your own address.');
  const e = directory.find(a);
  if (!e) throw fault('unknown', 'This wallet has not opened a private balance yet, so it cannot be paid privately. Its owner opens this page once; then it can.');
  return { pk: e.pk, E: e.E, address: a };
}

// ---- talking to the service: JSON and bytes; a refusal has { code, message }, too much to do is 503 with Retry-After ----
// An answer 5xx without a code comes from a web server on the way: whether what was sent has arrived it does not know ("unknown").
// quiet: ms without a single byte after which a reading is given up; everything on the page waits for it. sending: the same for something that is sent,
// which is not known to have failed then.
export function service(base, { fetch = globalThis.fetch.bind(globalThis), quiet = 45_000, sending = 90_000 } = {}) {
  const away = () => fault('offline', 'The private service does not answer right now. Try again in a moment.');
  const fail = async (r, sent = false) => {
    let j = {};
    try { j = await r.json(); } catch { /* not JSON */ }
    const e = j && j.error, told = typeof e === 'object' && !!e, more = { status: r.status, retry: Number(r.headers.get('retry-after')) || 0, bits: e?.bits };
    if (!told && sent && r.status >= 500) return fault('unknown', 'It is not clear whether the private service has taken this.', more);
    return fault(told ? e.code : r.status === 503 || r.status === 429 ? 'busy' : r.status >= 500 ? 'offline' : 'service', told ? e.message : typeof e === 'string' ? e : `The private service answered ${r.status}.`, more);
  };
  const call = async (path, init) => {
    try { return await fetch(base + path, { credentials: 'omit', ...init }); } catch { throw away(); }
  };
  // a reading, from the question to the last byte
  const reading = async (path, init, take) => {
    const stop = new AbortController();
    let timer = null;
    const again = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(), quiet); };
    again();
    try {
      const r = await call(path, { ...init, signal: stop.signal });
      again();
      if (!r.ok) throw await fail(r);
      return await take(r, again);
    } catch (e) { throw typeof e.code === 'string' ? e : away(); } finally { clearTimeout(timer); }
  };
  const whole = async (r, again) => {
    if (!r.body?.getReader) return new Uint8Array(await r.arrayBuffer());
    const parts = [], from = r.body.getReader();
    for (;;) { const { done, value } = await from.read(); if (done) break; again(); parts.push(value); }
    const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { all.set(p, at); at += p.length; }
    return all;
  };
  return {
    get: (path) => reading(path, { cache: 'no-store' }, (r) => r.json()),
    bytes: (path, again = false) => reading(path, again ? { cache: 'reload' } : {}, whole),
    async post(path, body) { const r = await call(path, { method: 'POST', signal: AbortSignal.timeout?.(sending), headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); if (!r.ok) throw await fail(r, true); return r.json().catch(() => { throw fault('unknown', 'It is not clear whether the private service has taken this.'); }); },
  };
}
