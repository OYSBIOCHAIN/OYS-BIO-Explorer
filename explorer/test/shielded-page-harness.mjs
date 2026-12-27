// Runs the script of Shielded.vue in node, with the real code for lists, amounts and plans, and stand-ins for wallet, service and prover.
// For shielded-page.test.mjs; made in the review of 20 December 2026.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
const ROOT = fileURLToPath(new URL('../web/', import.meta.url));
const req = createRequire(ROOT + 'package.json');
const url = (p) => pathToFileURL(p).href;
const vue = req('vue'), viem = req('viem');
export const c = await import(url(ROOT + 'src/lib/shielded-core.js'));
export const v1 = await import(url(ROOT + 'src/lib/private-tx-core.js'));
export const scReal = await import(url(ROOT + 'src/lib/shielded-client.js'));
export const { nextTick, reactive } = vue;
export const hooks = {};
export function page({ svc, prove, plan } = {}) {
  let src = readFileSync(ROOT + 'src/pages/Shielded.vue', 'utf8');
  src = src.slice(src.indexOf('<script setup>') + 14, src.indexOf('</script>')).replace(/^import .*$/gm, '');
  const wallet = reactive({ account: '0x' + 'aa'.repeat(20) });
  const log = [], taken = [];
  let spent = false; // the coin of the last order, in the state of the chain
  const sc = { ...scReal, plan: plan || ((u, { pay }) => ({ shape: pay.length > 1 ? 'L' : 'S', spend: [{ pos: 1 }], fee: pay.length > 1 ? 10n ** 8n : 10n ** 7n, total: 0n })), toBase64url: () => 'order', mostAtOnce: () => 10n ** 15n, mostOut: () => 10n ** 15n, historyOf: () => [...(hooks.history ?? []), ...taken], sendOrder: async (...a) => { const r = await svc(...a); if (r?.state === 'final' && !hooks.unseen) { const l = log.at(-1); taken.push(l.out > 0n ? { kind: 'withdrawal', time: Math.floor(Date.now() / 1000), pos: taken.length, to: l.to, v: l.out } : { kind: l.pay.length ? 'sent' : 'combined', time: Math.floor(Date.now() / 1000), pos: taken.length, lines: l.pay.map(([to, v]) => ({ id: String(BigInt(to)), to, v })) }); spent = true; } return r; } };
  const cc = { ...c, buildOrder: (o) => { spent = false; log.push({ pay: o.pay.map((p) => [p.address ?? 'oys1', p.v]), out: o.out, to: o.to }); return { order: { key: 'k', deadline: o.deadline }, input: {} }; }, readDisclosureKey: (K) => { hooks.K = K; return 1; }, encodeOrder: () => 1, withProof: () => 1 };
  const deps = { ...vue, vue, onBeforeRouteLeave() {}, getAddress: viem.getAddress, stringToHex: viem.stringToHex, toFunctionSelector: viem.toFunctionSelector, PageHead: 0, Loading: 0, wallet, hasWallet: () => true,
    connect: async () => wallet.account, restoreAccount: async () => {}, ensureChain: async () => {}, sendTransaction: 0, signTypedData: 0, pqFromApi: () => null, rpcCall: async (m) => { if (hooks.rpc) hooks.rpc(m); return '0x'; }, waitForReceipt: 0, walletError: (e) => e.message,
    store: { stats: {} }, loadStats: 0, isTestnet: () => false, sym: () => 'OYS', copy: 0, short: (a) => a.slice(0, 8), net: {}, apiBase: () => '', explorerHref: () => '', pqFromApi: () => null, c: cc, v1, sc, SWITCH_DATE: null, late: () => true, v2: {}, learnV2() {},
    prove: prove || (async () => ({ proof: 1, ms: 1 })), stopProver() {}, onMounted() {}, onBeforeUnmount() {}, window: { confirm: (t) => (hooks.confirm ? hooks.confirm(t) : true) }, document: { createElement: () => ({ click() { hooks.saved?.(this.download); } }) } };
  Object.assign(deps, { isSpent: () => spent, hooks });
  const names = Object.keys(deps).filter((n) => /^[a-zA-Z_$][\w$]*$/.test(n) && n !== 'default');
  const body = `${src}
  return { rows, queue, left, run, out, tab, msg, done, held, busy, me, info, s, paste, everybody, problems, total, many, fee, sends, sendPlan, action, go, useList, fill, dropBad, dropRow, setTab, setWay, toMe, readFile, csv, saveLeft, paid, sendAll, move, deliver, close, closeNow, onlyPublic, CONFIRM, view, upTo, cut, again, twiceN, dropTwice, pickTab, otherKey, takeKey, saveRest, proving,
    get dropped() { return dropped; },
    open(registered, account = wallet.account) { keys = { pk: 999n, owner: account }; dir = { find: (a) => registered(String(a).toLowerCase()), update: async () => dir }; notes = { set unspent(l) { this.other = l; }, get unspent() { return this.other ?? (isSpent() ? [{ pos: 2, v: 10n ** 15n }] : [{ pos: 1, v: 10n ** 15n }]); }, sent: [], balance: 10n ** 15n, scan: async () => {}, claimed: true }; feed = { tree: { root: () => 1n }, path: () => [], update: async () => feed }; svc = { get: async () => ({}) };
      this.notes = notes; this.setFind = (f) => { dir.find = f; }; fresh = async () => { if (hooks.fresh) await hooks.fresh(); return s.value; }; info.value = { open: true, state: 'open', limits: { deadline: 600 } }; s.value = { seq: 1, at: Math.floor(Date.now() / 1000), key: { K: (sc.KNOWN_KEYS?.[sc.CHAIN] ?? [1])[0], tag: 'k' } }; me.value = { owner: account }; view.balance = 10n ** 15n; view.turn++; } };`;
  const f = new Function(...names, body.replace('async function fresh()', 'let fresh; async function fresh0()'));
  const p = f(...names.map((n) => deps[n]));
  return Object.assign(p, { wallet, log });
}
export const A = (n) => '0x' + n.toString(16).padStart(40, '0').replace(/^0/, 'b');
export const all = (a) => /^0xb0*[0-9a-f]+$/.test(a) ? { pk: BigInt(a), E: new Uint8Array(32) } : null; // every address A(n) is registered
export const file = (text, wait = 0) => ({ target: { value: '', files: [{ name: 'list.csv', size: text.length, text: () => new Promise((r) => setTimeout(() => r(text), wait)) }] } });
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
