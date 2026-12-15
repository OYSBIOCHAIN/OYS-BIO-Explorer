// Private transactions version 2 (Testnet), on the side of the page: what the page takes from the service only after checking it against
// what two validators signed, the notes of a wallet read from the public feed, and the plan of an order. The format of everything is in
// shielded-core.js; the service is shielded/service (DESIGN.md). Nothing here keeps anything outside the memory of the tab.
//
//   - the state the page shows is a step that two of the three validators signed (their addresses are built into the page);
//   - every page of the feed and of the list of private addresses is checked against the chains in that state before it is used;
//   - the keys come from one signature of a fixed text, asked for twice before anything is registered or added (review F1);
//   - the private address of a 0x address comes from the list, with the signature of its owner: a server cannot swap it;
//   - the page asks for no note and no path: it reads the whole feed, so the service does not learn which notes are whose.
import * as c from './shielded-core.js';
import { NETWORKS, GWEI, formatAmount, keccak, signerOf } from './private-tx-core.js';

export const CHAIN = 69798;
export const NETWORK = NETWORKS[CHAIN]; // the three validators that sign, and how many must
export const ONE = 10n ** 18n; // wei of one OYS
export const toWei = (gwei) => BigInt(gwei) * GWEI;
export const toGwei = (wei) => (wei === null || wei % GWEI ? null : wei / GWEI);
export const show = (gwei) => formatAmount(toWei(gwei)).replace(/^(\d+)/, (i) => i.replace(/\B(?=(\d{3})+(?!\d))/g, ','));
const fault = (code, message, more = {}) => Object.assign(new Error(message), { code, ...more });

// ---- the words the page uses for what this is and what it is not (SPEC section 14, review-crypto.md F3) ----
export const TEXTS = {
  privacy: 'Private from the public, the explorer and the validators. Not anonymous: an offline disclosure key can open a single transfer when the law requires it.',
  audit: 'Not independently audited.',
  setup: 'The second phase of the trusted setup of the circuits was made by OysBio alone so far, so today you trust OysBio not to have kept its secret parts; an outside contribution is required before any Mainnet use.',
  setupHow: 'It had three contributions, one on each validator server, and after them a public beacon: the hash of an Ethereum Mainnet block that was announced before the last contribution.',
  holders: 'Its secret is made of two halves. On the Testnet OysBio keeps both, apart from each other and never on a server. Opening one transfer needs both, and each opening is written into a log that can be shown to an auditor. No validator and no web server holds it.',
  optional: 'This is an optional service next to the chain. OYS itself stays a transparent coin, and every transaction on the chain is public. Nobody uses the service unless they open it.',
  key: 'Your wallet signs one fixed text that names app.oys.bio. Whoever has that signature can spend your private balance: sign it only on app.oys.bio.',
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

const NOT_SIGNED = 'What the service sent is not signed by two validators. Nothing was read from it, and nothing can be sent.';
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

// ---- the feed: every entry of the book, page by page; a full page never changes ----
const SIZE = { 1: c.ENTRY_BYTES.S, 2: c.ENTRY_BYTES.L, 3: c.ENTRY_BYTES.note, 4: c.ENTRY_BYTES.claim };
const HEAD = 11;
// the bytes of each entry of a page, as the validators chain them
export function entryBytes(bytes) {
  const out = [];
  for (let o = HEAD; o < bytes.length;) { const n = SIZE[bytes[o]]; if (!n || o + n > bytes.length) throw fault('feed', 'A page of the feed cannot be read.'); out.push(bytes.subarray(o, o + n)); o += n; }
  return out;
}
const WRONG_FEED = 'The transfers that the service sent do not match what two validators signed. Nothing was read from them. Try again later.';
export class Feed {
  constructor(chainId = CHAIN) { Object.assign(this, { chainId, full: [], open: null, tree: null, rows: new Map() }); }
  // Reads what is new up to the signed statement s. get(n) -> the bytes of page n. onPage(done, all) tells how far it is.
  async update(s, get, onPage = () => {}) {
    const want = s.feed.pages;
    try {
      if (this.full.length > want) throw new Error('fewer pages than before');
      for (let n = this.full.length; n < want; n++) {
        const bytes = await get(n);
        const page = c.decodePage(bytes, { chainId: this.chainId, number: n });
        const leaves = c.pageLeaves(page);
        this.full.push({ number: n, digest: c.pageDigest(bytes), root: hex32(c.pageRoot(leaves)), page, leaves });
        onPage(n + 1, want + 1);
      }
      let chain = ZERO;
      for (const p of this.full) chain = feedChain(chain, p);
      if (chain !== s.feed.chain) throw new Error('the chain of the full pages');
      const bytes = await get(want);
      const page = c.decodePage(bytes, { chainId: this.chainId, number: want });
      let open = ZERO;
      for (const b of entryBytes(bytes)) open = openChain(open, b);
      if (open !== s.feed.open) throw new Error('the open page');
      const tree = new c.Tree();
      for (const p of this.full) tree.push(BigInt(p.root));
      for (const e of page.entries) tree.append(e.shape ? e.cm : [e.cm]);
      if (hex32(tree.root()) !== s.tree.root || tree.size !== s.tree.size) throw new Error('the root of the tree');
      Object.assign(this, { open: page, tree });
      onPage(want + 1, want + 1);
      return this;
    } catch (e) {
      Object.assign(this, { full: [], open: null, tree: null, rows: new Map() }); // nothing of it is used again
      if (e.code === 'offline' || e.status) throw e;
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
const WRONG_LIST = 'The list of private addresses that the service sent does not match what two validators signed. Try again later.';
export class Directory {
  constructor(chainId = CHAIN) { Object.assign(this, { chainId, full: [], count: 0, owners: new Map() }); }
  async update(s, get) {
    const { count } = s.registrations, whole = Math.floor(count / c.PAGE), R = c.REGISTRATION_BYTES;
    try {
      if (this.full.length > whole) throw new Error('fewer pages than before');
      for (let n = this.full.length; n < whole; n++) {
        const bytes = await get(n);
        if (bytes.length !== c.PAGE * R) throw new Error('a page of the list');
        this.full.push({ number: n, digest: c.pageDigest(bytes), bytes });
      }
      let chain = ZERO;
      for (const p of this.full) chain = listChain(chain, p);
      if (chain !== s.registrations.chain) throw new Error('the chain of the list');
      const rest = count % c.PAGE, bytes = rest ? await get(whole) : new Uint8Array(0);
      if (bytes.length !== rest * R) throw new Error('the open page of the list');
      let open = ZERO;
      for (let o = 0; o < bytes.length; o += R) open = openChain(open, bytes.subarray(o, o + R));
      if (open !== s.registrations.open) throw new Error('the open page of the list');
      // the newest good entry of each address counts: a server could add none that its owner did not sign
      const owners = new Map();
      for (const b of [...this.full.map((p) => p.bytes), bytes]) {
        for (let o = 0; o < b.length; o += R) {
          let e;
          try { e = c.decodeRegistration(b.subarray(o, o + R)); } catch { continue; }
          if (!c.registrationProblem(e, this.chainId)) owners.set(e.owner, e);
        }
      }
      Object.assign(this, { count, owners });
      return this;
    } catch (e) {
      Object.assign(this, { full: [], count: 0, owners: new Map() });
      if (e.code === 'offline' || e.status) throw e;
      throw fault('list', WRONG_LIST);
    }
  }
  find(address) { return this.owners.get(String(address ?? '').toLowerCase()) ?? null; }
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
  constructor(keys) { Object.assign(this, { keys, done: [], known: new Map(), notes: [], unspent: [], sent: [], balance: 0n, claimed: false }); }
  async scan(feed, onPage = () => {}) {
    for (let n = this.done.length; n < feed.full.length; n++) {
      const page = feed.full[n].page;
      this.done.push(this.read(page, this.known, await c.sharedSecrets(this.keys.x, c.pagePoints(page))));
      onPage(n + 1, feed.full.length + 1);
    }
    const known = new Map(this.known), open = feed.open; // the open page is read again each time: it grows
    const last = this.read(open, known, await c.sharedSecrets(this.keys.x, c.pagePoints(open)));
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
// open: the withdrawals on their way ({ to, amount (gwei), at }), to tell which are paid.
export function historyOf(wallet, directory, { chainId = CHAIN, open = [] } = {}) {
  const out = [];
  for (const n of wallet.notes) {
    if (n.change) continue;
    if (n.claim) out.push({ kind: 'claim', time: n.time, pos: n.pos, v: n.v, by: n.from.address === wallet.keys.owner ? null : n.from.address });
    else if (n.source === c.SOURCES.deposit) out.push({ kind: 'added', time: n.time, pos: n.pos, v: n.v, tx: n.ref });
    else if (n.source === c.SOURCES.waiting) out.push({ kind: 'waiting', time: n.time, pos: n.pos, v: n.v });
    else out.push({ kind: 'received', time: n.time, pos: n.pos, v: n.v, from: n.from && c.senderMatches(n.from, directory.find(n.from.address)) ? n.from.address : null, memo: n.memo });
  }
  for (const s of wallet.sent) {
    const fee = c.LIMITS.price[s.shape], lines = (s.lines ?? []).map((l) => ({ to: l.address ?? c.addressText({ pk: l.pk, E: l.E }, chainId), v: l.v, memo: l.memo }));
    const base = { time: s.time, pos: s.first, fee, lines };
    if (s.out > 0n) out.push({ ...base, kind: 'withdrawal', to: s.to, v: s.out, paid: !open.some((w) => w.to === s.to && BigInt(w.amount) === s.out && w.at === s.time) });
    else if (lines.length) out.push({ ...base, kind: 'sent', v: lines.reduce((t, l) => t + l.v, 0n) });
    else out.push({ ...base, kind: 'combined', v: 0n });
  }
  return out.sort((a, b) => b.time - a.time || b.pos - a.pos);
}

// ---- the plan of an order: which shape, which notes ----
export const MOST = c.SHAPES.L.nOut - 1; // receivers in one order
export function plan(unspent, { pay = [], out = 0n } = {}) {
  if (pay.length > MOST) throw fault('many', `At most ${MOST} wallets in one send.`);
  const total = pay.reduce((t, p) => t + p.v, 0n) + out;
  const shapes = pay.length <= 1 ? ['S', 'L'] : ['L'];
  for (const shape of shapes) {
    const fee = c.LIMITS.price[shape], spend = c.chooseNotes(unspent, total + fee, c.SHAPES[shape].nIn);
    if (spend) return { shape, spend, fee, total };
  }
  const have = unspent.reduce((t, n) => t + n.v, 0n);
  if (have < total + c.LIMITS.price[shapes[0]]) throw fault('balance', 'Not enough in your private balance, with the price of the transfer.');
  throw fault('pieces', 'Your private balance is in more pieces than one transfer can spend. Combine them first.');
}
// Up to four small notes into one, for the price of an order L (two into one for the price of S when there are only two or three).
export function planCombine(unspent) {
  const shape = unspent.length >= 4 ? 'L' : 'S', fee = c.LIMITS.price[shape];
  const spend = unspent.length >= 2 ? c.chooseNotes(unspent, fee, c.SHAPES[shape].nIn) : null;
  if (!spend || spend.length < 2) throw fault('pieces', 'There is nothing to combine.');
  return { shape, spend, fee, total: 0n };
}

// A recipient as typed: a 0x address (found in the list) or a private address (oyst1…). Returns { pk, E, address } or throws a text.
export function recipient(text, directory, { self, chainId = CHAIN } = {}) {
  const t = String(text ?? '').trim();
  if (!t) throw fault('to', 'Enter an address.');
  if (/^oyst1/i.test(t)) {
    const a = c.readAddress(t, chainId);
    if (self && a.pk === self.pk) throw fault('to', 'That is your own private address.');
    return { pk: a.pk, E: a.E, address: null };
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(t)) throw fault('to', 'An address is 0x followed by 40 characters, or a private address that starts with oyst1.');
  const a = t.toLowerCase();
  if (self && a === self.owner) throw fault('to', 'That is your own address.');
  const e = directory.find(a);
  if (!e) throw fault('unknown', 'This wallet has not opened a private balance yet, so it cannot be paid privately. Its owner opens this page once; then it can.');
  return { pk: e.pk, E: e.E, address: a };
}

// ---- talking to the service: JSON and bytes; a refusal has { code, message }, too much to do is 503 with Retry-After ----
export function service(base, { fetch = globalThis.fetch.bind(globalThis) } = {}) {
  const fail = async (r) => {
    let j = {};
    try { j = await r.json(); } catch { /* not JSON */ }
    const e = j && j.error;
    return fault(typeof e === 'object' && e ? e.code : r.status === 503 ? 'busy' : r.status === 429 ? 'busy' : 'service', typeof e === 'object' && e ? e.message : typeof e === 'string' ? e : `The private service answered ${r.status}.`, { status: r.status, retry: Number(r.headers.get('retry-after')) || 0, bits: e?.bits });
  };
  const call = async (path, init) => {
    try { return await fetch(base + path, { credentials: 'omit', ...init }); } catch { throw fault('offline', 'The private service does not answer right now. Try again in a moment.'); }
  };
  return {
    async get(path) { const r = await call(path, { cache: 'no-store' }); if (!r.ok) throw await fail(r); return r.json(); },
    async bytes(path, again = false) { const r = await call(path, again ? { cache: 'reload' } : {}); if (!r.ok) throw await fail(r); return new Uint8Array(await r.arrayBuffer()); },
    async post(path, body) { const r = await call(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); if (!r.ok) throw await fail(r); return r.json(); },
  };
}
