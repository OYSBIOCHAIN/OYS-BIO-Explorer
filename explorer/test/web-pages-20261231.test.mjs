// Pages: a sent transaction without an answer, the numbers of a stopped mint, reserved names, the pinned bridge, and jobs after a reload.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { mustSucceed, NOT_SEEN } from '../web/src/lib/tx-outcome.js';

const read = (f) => fs.readFileSync(fileURLToPath(new URL(`../web/src/${f}`, import.meta.url)), 'utf8').replace(/\r\n/g, '\n');
// one top-level piece of a page's script: from its first line to the line that closes it
function piece(src, first) {
  const at = src.indexOf(first);
  assert.ok(at >= 0, first);
  const end = src.indexOf('\n}', at);
  return src.slice(at, end + 2);
}
const line = (src, first) => { const at = src.indexOf(first); assert.ok(at >= 0, first); return src.slice(at, src.indexOf('\n', at)); };
const make = (code, names, give) => new Function(...Object.keys(names), `${code}\nreturn ${give};`)(...Object.values(names));
const ref = (value) => ({ value });

test('no page calls a transaction without an answer "failed or still pending", or a success', async () => {
  const seen = [];
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = `${d}/${e.name}`; if (e.isDirectory()) walk(p); else if (/\.(vue|js)$/.test(p) && /failed or is still pending/.test(fs.readFileSync(p, 'utf8'))) seen.push(p); } };
  walk(fileURLToPath(new URL('../web/src', import.meta.url)));
  assert.deepEqual(seen, []);
  // Names: finish() shows the success text only for a receipt that says so
  const done = ref(null);
  const finish = (rc) => make(piece(read('pages/Names.vue'), 'async function finish('), { busy: ref(''), waitForReceipt: async () => rc, mustSucceed, forgetName: () => {}, done, loadMine: async () => {} }, 'finish')('0x1', '0xh', 'yours');
  await assert.rejects(finish(null), (e) => e.message === NOT_SEEN && e.unsure);
  await assert.rejects(finish({ status: '0x0' }), /refused this transaction/);
  assert.equal(done.value, null);
  await finish({ status: '0x1' });
  assert.equal(done.value.text, 'yours');
});

test('the exchange empties the amounts when a swap has no answer', async () => {
  const src = read('components/SwapTicket.vue'), amountIn = ref('5'), amountOut = ref('6'), msg = ref('');
  let fail = Object.assign(new Error(NOT_SEEN), { unsure: true });
  const go = make(piece(src, 'async function goNow('), { msg, txHash: ref(''), wallet: { account: '0x1' }, action: ref({ ok: true }), num: String, fromUnits: String, inWei: ref(5n), outWei: ref(6n), decIn: ref(0), decOut: ref(0), T: () => ({ symbol: 'X' }), fromT: ref('a'), toT: ref('b'), route: ref({}), exact: ref('in'), prefs: {}, busy: ref(''), amountIn, amountOut, executeSwap: async () => { throw fail; }, walletError: (e) => e.message }, 'goNow');
  await go();
  assert.deepEqual([amountIn.value, amountOut.value, msg.value], ['', '', NOT_SEEN]);
  amountIn.value = '5'; fail = new Error('User rejected');
  await go();
  assert.equal(amountIn.value, '5', 'after a refusal the amount stays');
});

test('Studio: a stopped folder mint continues with the rest; sets are measured in bytes; OYSD and GHAI are reserved', async () => {
  const src = read('pages/Create.vue');
  const mt = { collection: '0x1', to: '', mode: 'folder', count: '1200', items: [] };
  let minted = 0, stopAt = 1000;
  const run = make(piece(src, 'async function runMint('), { mt, getAddress: (x) => x, encodeFunctionData: ({ args }) => args[1], NFT: [], mintedIds: () => [], result: ref(null), send: async (me, tx) => { if (minted >= stopAt) throw new Error('User rejected'); minted += Number(tx.data); return {}; } }, 'runMint');
  await assert.rejects(run('0x1'), /rejected/);
  assert.equal(mt.count, '200');
  stopAt = Infinity;
  await run('0x1');
  assert.equal(minted, 1200);
  const bytesOf = make(line(src, 'const bytesOf ='), {}, 'bytesOf');
  assert.equal(bytesOf('龙'.repeat(10)), 30);
  assert.ok(!/bytes \+ u\.length|JSON\.stringify\(it\)\.length/.test(src));
  const [name, symbol] = make(`${line(src, 'const reservedName =')}\n${line(src, 'const reservedSymbol =')}`, {}, '[reservedName, reservedSymbol]');
  for (const x of ['OYS', 'oysd', 'wOYSD', 'GHAI', 'tghai']) assert.ok(symbol(x) && name(x), x);
  for (const x of ['OysBio Dollar', 'Oys Dollar', 'GHAI token']) assert.ok(name(x), x);
  for (const x of ['Oyster', 'GHAIA', 'Ghana coin', 'Dollar club']) assert.ok(!name(x), x);
});

test('private payments: after a reload a request that may have gone out is not called unsent, and the spent coin tells', () => {
  const src = read('pages/Private.vue'), RELAY_UNKNOWN = 'it may have gone out';
  const store = JSON.stringify(['proving', 'relaying', 'sending', 'sent'].map((phase, i) => ({ key: String(i), kind: 'send', phase, txs: {}, final: null, nf: i === 1 ? '7' : undefined })));
  const jobs = ref([]);
  const names = { RELAY_UNKNOWN, localStorage: { getItem: () => store }, jobs, jobsKey: () => 'k', KINDS: ['send'], follow: () => {} };
  make(`${line(src, 'const CUT =')}\n${piece(src, 'function loadJobs(')}`, names, 'loadJobs')();
  assert.deepEqual(jobs.value.map((j) => [j.phase, j.error || null]).slice(0, 2), [['stopped', null], ['stopped', RELAY_UNKNOWN]]);
  assert.match(jobs.value[2].error, /Look in your wallet/);
  assert.equal(jobs.value[3].phase, 'sent');
  const at = src.indexOf('watch(rows, () => {'), body = src.slice(at, src.indexOf('\n});', at) + 4);
  const update = (key, patch) => { jobs.value = jobs.value.map((j) => (j.key === key ? { ...j, ...patch } : j)); };
  make(body, { watch: (r, f) => f(), rows: ref([]), jobs, update, noteOf: () => null, events: ref({ withdrawals: [{ spentNullifier: '0x07', tx: '0xabc' }] }) }, '0');
  assert.deepEqual([jobs.value[1].final, jobs.value[1].phase, jobs.value[1].txs.relay], ['SUCCESS', 'sent', '0xabc']);
  assert.deepEqual(jobs.value.filter((j) => j.final).length, 1);
});

test('private payments use the bridge that is built into the page, and refuse another one', async () => {
  const src = read('pages/Private.vue');
  const { bridgeMismatch, pinnedBridge, HYPERLANE } = await import('../web/src/lib/pins.js');
  const id = Number(Object.keys(HYPERLANE).find((k) => HYPERLANE[k])), want = HYPERLANE[id], p = want.routes[0], binfo = ref(null);
  const good = { enabled: true, chainId: id, remote: { chainId: want.remote.chainId, mailbox: want.remote.mailbox, walletRpc: 'https://evil.example' }, local: { mailbox: want.localMailbox }, routes: [{ local: p.local, remote: p.remote, fee: { in: '1', out: '1' } }] };
  const load = (b) => make(piece(src, 'async function refreshSide('), { loadIntents: async () => null, api: async () => b, intentsPinMismatch: () => null, iinfo: ref(null), binfo, network: async () => ({ chainId: id }), bridgeMismatch, pinnedBridge, loadDex: async () => {}, f: { out: 'x' }, refreshWallet: async () => {} }, 'refreshSide')();
  await load(good);
  assert.equal(binfo.value.enabled, true);
  assert.equal(binfo.value.remote.walletRpc, want.remote.walletRpc);
  for (const bad of [{ ...good, routes: [{ ...good.routes[0], remote: '0x' + '66'.repeat(20) }] }, { ...good, routes: [{ ...good.routes[0], fee: { in: '9000000000000000000', out: '1' } }] }]) { await load(bad); assert.equal(binfo.value.enabled, false); }
});

test('timelock calls: an empty delay or amount and a mistyped timelock are refused, and the sentences name the contract', async () => {
  const G = await import('../web/src/lib/governance-core.js');
  const LOCK = '0x20577897632DE626241F02151f685e9ff420F5Ee', WHO = '0x436cB8dB0C7561d89B32249a00Eab885469cD83F', salt = G.saltOf('x');
  const wrong = LOCK.replace('DE', 'dE');
  for (const seconds of ['', ' ', null, undefined, 0, '0', '1.5', -1]) assert.throws(() => G.actions.updateDelay({ timelock: LOCK, seconds }), /whole number/);
  const action = G.actions.grantRole({ timelock: LOCK, role: 'PROPOSER', account: WHO });
  assert.throws(() => G.scheduleTx({ timelock: LOCK, action, salt, delay: '' }), /whole number/);
  assert.throws(() => G.actions.call({ target: WHO, value: '', data: '0x' }), /amount/);
  for (const f of [() => G.actions.updateDelay({ timelock: wrong, seconds: 172800 }), () => G.scheduleTx({ timelock: wrong, action, salt }), () => G.executeTx({ timelock: wrong, action, salt }), () => G.cancelTx({ timelock: wrong, id: salt })]) assert.throws(f, /typing error/);
  assert.equal(G.scheduleTx({ timelock: LOCK.toLowerCase(), action, salt }).to, LOCK);
  const low = G.describeAction(G.actions.updateDelay({ timelock: LOCK, seconds: 3600 })), same = G.describeAction(G.actions.updateDelay({ timelock: LOCK, seconds: 172800 }));
  assert.ok(low.text.includes(LOCK) && /under 2 days/.test(low.warn) && same.warn === null);
  const grant = G.describeAction(action);
  assert.ok(grant.text.includes(LOCK) && grant.text.includes(WHO) && grant.warn);
  assert.equal(G.describeAction(G.actions.grantRole({ timelock: LOCK, role: 'PROPOSER', account: LOCK })).warn, null);
  assert.match(G.describeTimelock(G.decodeTimelockTx(G.executeTx({ timelock: LOCK, action, salt }), LOCK), { label: 'L' }).text, /^Run in L: Grant /);
});
