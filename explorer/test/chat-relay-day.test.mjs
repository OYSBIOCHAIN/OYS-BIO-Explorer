// OysBio Chat: one network cannot use up the gas money of the relay for everybody, and a message whose signature does not fit never
// speaks for a friend in the list of chats. The relay runs on a made-up node, with a clock moved by hand.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createRequire, register } from 'node:module';
import * as cc from '../web/src/lib/chat-crypto.js';

const require = createRequire(import.meta.url);
const { createChat, ENVELOPE } = require('../lib/chat.js');
const { privateKeyToAccount } = require('viem/accounts');
const { parseTransaction, keccak256 } = require('viem');
const none = 'data:text/javascript,export const api=0,post=0,rpcCall=0,sendTransaction=0,waitForReceipt=0;';
register('data:text/javascript,' + encodeURIComponent('export async function resolve(s, c, next) { return c.parentURL && c.parentURL.endsWith("/chat-client.js") && /^.\\/(api|wallet).js$/.test(s) ? { url: ' + JSON.stringify(none) + ', shortCircuit: true } : next(s, c); }'));
const { conversations } = await import('../web/src/lib/chat-client.js');

const GWEI = 10n ** 9n;
const hex = (n) => '0x' + BigInt(n).toString(16);
const err = (status, m) => Object.assign(new Error(m), { status });
const envelope = () => { const b = crypto.randomBytes(ENVELOPE); b[0] = 1; b[1] = 2; return '0x' + b.toString('hex'); };
function relay(t, env = {}) {
  let clock = Date.UTC(2027, 0, 1);
  t.mock.method(Date, 'now', () => clock);
  const wait = setTimeout;
  t.mock.method(globalThis, 'setTimeout', (f, ms, ...a) => wait(f, 0, ...a)); // the wait for a receipt is not waited here
  let nonce = 0;
  const used = new Map();
  const gasOf = (data) => 51000 + ((data.length - 2) / 2) * 24; // about 108,000 for one message
  const rpc = async (m, p) => {
    if (m === 'eth_getBalance') return hex(10n ** 20n);
    if (m === 'eth_gasPrice') return hex(GWEI);
    if (m === 'eth_getTransactionCount') return hex(nonce);
    if (m === 'eth_estimateGas') return hex(gasOf(p[0].data));
    if (m === 'eth_sendRawTransaction') { nonce++; used.set(keccak256(p[0]), gasOf(parseTransaction(p[0]).data)); return keccak256(p[0]); }
    if (m === 'eth_getTransactionReceipt') return { blockNumber: '0x1', status: '0x1', gasUsed: hex(used.get(p[0])), effectiveGasPrice: hex(GWEI) };
    throw new Error(m);
  };
  const chat = createChat({
    NETWORK: 'mainnet', network: { name: 'Test', chainId: 31337, testnet: false }, ROOT: '/nonexistent', rpc,
    systemContracts: () => ({ contracts: { OysBioChat: { address: '0x' + 'ab'.repeat(20), block: 1 } } }),
    envFor: (n) => ({ CHAT_POW_BITS: '0', CHAT_BATCH_MS: '600000', ...env })[n] || '', httpError: err, rateLimit: () => {}, readJson: async (r) => r.body, log: () => {},
    relayAccount: privateKeyToAccount('0x' + '44'.repeat(32)), clientKey: (r) => r.ip,
  });
  const drain = async () => { for (let n = Infinity; chat._test.queue.length && chat._test.queue.length < n;) { n = chat._test.queue.length; await chat._test.flush(); } };
  const one = (ip) => chat.apiRelay({ ip, body: { data: envelope() } }).then(() => 'ok', (e) => e.status + ' ' + e.message);
  const many = (ip, n = 24) => chat.apiRelayMany({ ip, body: { data: Array.from({ length: n }, envelope) } }).then(() => 'ok', (e) => e.status + ' ' + e.message);
  // everything a network may send for the hours to come
  const flood = async (net, hours) => {
    let sent = 0;
    let last = '';
    for (let h = 0; h < hours; h++) {
      while ((last = await many(net + '.' + (1 + h))) === 'ok') { sent += 24; await drain(); }
      while ((last = await one(net + '.' + (1 + h))) === 'ok') { sent++; if (chat._test.queue.length >= 24) await drain(); }
      await drain();
      if (/share/.test(last)) break;
      clock += 3600e3;
    }
    return { sent, last };
  };
  return { chat, one, many, drain, flood, hours: (n) => { clock += n * 3600e3; }, spent: () => chat.metrics().spent24h };
}

test('one network gets a quarter of the gas money of a day; everybody else still sends', async (t) => {
  const r = relay(t);
  const a = await r.flood('203.0.113', 6);
  assert.ok(a.sent > 550 && a.sent < 600, 'about a quarter of 2,300: ' + a.sent);
  assert.match(a.last, /^503 Your network used its share of the relay for today/);
  assert.ok(r.spent() < 0.07, String(r.spent()));
  assert.equal(await r.one('198.51.100.9'), 'ok');
  await r.drain();
  r.hours(25);
  assert.equal(await r.one('203.0.113.5'), 'ok', 'a day later its share is free again');
});

test('three loud networks leave the last quarter: a group of 100 can still be made there', async (t) => {
  const r = relay(t);
  // within the hour limits of each network, so it takes them some hours
  for (const net of ['203.0.113', '192.0.2', '198.18.0', '198.18.1']) await r.flood(net, 3);
  assert.ok(r.spent() >= 0.1875 && r.spent() < 0.21, String(r.spent()));
  let sent = 0;
  for (let i = 0; i < 5; i++) { if ((await r.many('198.51.100.9', i < 4 ? 24 : 7)) === 'ok') sent += i < 4 ? 24 : 7; await r.drain(); }
  assert.equal(sent, 103);
  assert.equal(await r.one('198.51.100.9'), 'ok');
});

test('a queue that waits for gas money says so, and takes nothing more', async (t) => {
  const r = relay(t, { CHAT_RELAY_DAILY_OYS: '0.004' });
  assert.equal(await r.many('203.0.113.1'), 'ok');
  await r.drain();
  assert.equal(r.chat._test.queue.length, 24, 'the batch does not fit into the budget');
  assert.match(await r.one('198.51.100.9'), /^503 The relay used its gas for today/);
  assert.match(await r.many('198.51.100.9'), /^503 The relay used its gas for today/);
  assert.equal(r.chat._test.queue.length, 24);
});

const person = async (n) => { const w = privateKeyToAccount('0x' + n.repeat(32)); const ad = w.address.toLowerCase(); return { ad, keys: cc.keysFrom(await w.signMessage({ message: cc.keyText(ad) }), ad) }; };
test('a message that only claims to be from a friend is not the last word of that chat', async () => {
  const [me, friend, mallory] = [await person('11'), await person('22'), await person('33')];
  const shape = (env, block) => { const o = cc.open(env, me.keys); return { id: o.id, from: o.body.f, to: o.body.t, text: cc.cleanText(o.body.m), sealed: true, block, log: 0, check: cc.checkFrom(o, { me: me.ad, senderKeys: [friend.keys.bundleHex] }) }; };
  const good = shape(cc.seal({ me: friend.keys, from: friend.ad, to: me.ad, toBundle: me.keys.bundleHex, text: 'See you tomorrow.' }), 100);
  const forged = shape(cc.seal({ me: mallory.keys, from: friend.ad, to: me.ad, toBundle: me.keys.bundleHex, text: 'Pay to my new wallet.' }), 200);
  assert.deepEqual([good.check, forged.check], ['ok', 'unsigned']);
  for (const list of [[good, forged], [forged, good]]) assert.equal(conversations(list, me.ad)[0].last, good);
  assert.equal(conversations([forged], me.ad)[0].last, forged, 'a chat with nothing else still has its row');
  // and it does not lift that chat over one with a newer proven message
  const other = { ...good, id: 'x', from: '0x' + '55'.repeat(20), block: 150 };
  assert.deepEqual(conversations([good, forged, other], me.ad).map((c) => c.last.block), [150, 100]);

  // what the page shows for it
  const vue = fs.readFileSync(new URL('../web/src/pages/Chat.vue', import.meta.url), 'utf8');
  const line = (name) => vue.split('\n').find((l) => l.startsWith('const ' + name + ' = '));
  const show = new Function('me', 'whoOf', 'short', [line('senderOf'), line('saidBy'), line('preview')].join('\n') + '\nreturn { saidBy, preview };')({ value: me.ad }, () => 'Ana', (x) => x);
  assert.equal(show.preview(good), 'See you tomorrow.');
  assert.equal(show.preview({ ...good, from: me.ad }), 'You: See you tomorrow.');
  assert.equal(show.preview(forged), 'Message with an unproved sender');
  assert.equal(show.saidBy(good), 'Ana');
  assert.equal(show.saidBy(forged), 'Ana (sender not proved)');
  assert.match(vue, /cv\.unreadCount\(view\.value, id, all\.filter\(\(m\) => m\.check === 'ok'\), me\.value\)/);
  assert.match(vue, /cv\.selectionText\(pickedMsgs\.value, saidBy\)/);
  assert.doesNotMatch(vue, /class="ct-quote"[^\n]*\{\{ senderOf\(/);
});
