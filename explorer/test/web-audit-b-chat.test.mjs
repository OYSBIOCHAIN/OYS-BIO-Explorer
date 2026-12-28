// OysBio Chat: keys are given out only while the wallet still uses the account that signed for
// them, and what is sent from the wallet names the account it was written with. lib/chat-client.js runs with its API and wallet
// replaced (module hooks).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register, createRequire } from 'node:module';
import * as cc from '../web/src/lib/chat-crypto.js';

const require = createRequire(import.meta.url);
const { privateKeyToAccount } = require('viem/accounts');
const apiStub = 'data:text/javascript,' + encodeURIComponent('export const api = (p) => globalThis.__bApi(p); export const post = () => { throw new Error("no post here"); };');
const walletStub = 'data:text/javascript,' + encodeURIComponent('export const rpcCall = (m, p) => globalThis.__bRpc(m, p); export const sendTransaction = async (tx) => { globalThis.__bSent.push(tx); return "0x" + "ab".repeat(32); }; export const waitForReceipt = async () => ({ status: "0x1", blockNumber: "0x7" });');
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (c.parentURL && c.parentURL.endsWith('/web/src/lib/chat-client.js')) {
    if (s === './api.js') return { url: ${JSON.stringify(apiStub)}, shortCircuit: true };
    if (s === './wallet.js') return { url: ${JSON.stringify(walletStub)}, shortCircuit: true };
  }
  return next(s, c);
}`));
const chat = await import('../web/src/lib/chat-client.js');

// test accounts, made from fixed numbers; they hold nothing
const A = privateKeyToAccount('0x' + '1a'.repeat(32));
const B = privateKeyToAccount('0x' + '2b'.repeat(32));
const a = A.address.toLowerCase(), b = B.address.toLowerCase();
const sign = (m, [raw]) => { assert.equal(m, 'personal_sign'); return A.signMessage({ message: { raw } }); };

test('keys are given out only while the page still uses the account that signed', async () => {
  let now = a;
  globalThis.__bRpc = sign;
  const first = await chat.openKeys(a, { current: () => now });
  assert.equal(first.matches, null);
  const again = await chat.openKeys(a, { published: first.keys.bundleHex, current: () => A.address });
  assert.equal(again.matches, true, 'the spelling of the address does not matter');
  globalThis.__bRpc = async (m, p) => { const s = await sign(m, p); now = b; return s; }; // the wallet is switched while it asks
  for (const published of [null, first.keys.bundleHex]) {
    now = a;
    await assert.rejects(chat.openKeys(a, { published, current: () => now }), (e) => e.code === 'moved' && /another account now/.test(e.message));
  }
  globalThis.__bRpc = async (m, p) => { const s = await sign(m, p); now = ''; return s; }; // disconnected
  now = a;
  await assert.rejects(chat.openKeys(a, { published: first.keys.bundleHex, current: () => now }), (e) => e.code === 'moved');
});

test('a public message, a message with coins and a key are sent for the account they were made with', async () => {
  globalThis.__bRpc = sign;
  globalThis.__bApi = async (p) => (/^\/chat\/key/.test(p) ? { valid: true, key: mine.bundleHex, block: 1 } : { chainId: 69798 });
  globalThis.__bSent = [];
  const mine = cc.keysFrom(await A.signMessage({ message: cc.keyText(a) }), a);
  const box = '0x' + '6b'.repeat(20);
  await chat.sendPublic({ chat: box, from: a, to: b, text: 'hello' });
  await chat.sendMessage({ chat: box, keys: mine, from: a, to: b, text: 'hello', value: 5n });
  await chat.publishKey(box, mine, () => {}, a);
  assert.deepEqual(globalThis.__bSent.map((t) => [t.to, t.expect]), [[box, a], [box, a], [box, a]]);
});
