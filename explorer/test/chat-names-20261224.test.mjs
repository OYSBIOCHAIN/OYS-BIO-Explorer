// OysBio Chat takes OysBio Names as recipients (24 Dec 2026): a new chat, the public message of the first screen, group members
// (create and add) and ?to= links accept a name such as "arnod07" besides an address and a saved contact. The name counts only
// when addressOf() of the network's Names contract gives an address: the web page asks GET /api/names/resolve of the explorer
// that serves it, OysBio Wallet (pinNames, 0.10.16) reads addressOf() through its own node. A name that does not resolve
// sends nothing. Here lib/chat-client.js runs with its API and wallet replaced (module hooks), and the page is read as text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { register, createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(HERE, '..', 'web', 'package.json'));
const { encodeFunctionResult, decodeFunctionData, parseAbi } = require('viem');
const src = (p) => fs.readFileSync(path.join(HERE, '..', p), 'utf8');

const apiStub = 'data:text/javascript,' + encodeURIComponent('export const api = (p) => globalThis.__chatApi(p); export const post = () => { throw new Error("no post here"); };');
const walletStub = 'data:text/javascript,' + encodeURIComponent('export const rpcCall = (m, p) => globalThis.__chatRpc(m, p); export const sendTransaction = () => { throw new Error("no send here"); }; export const waitForReceipt = async () => null;');
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s, c, next) {
  if (c.parentURL && c.parentURL.endsWith('/web/src/lib/chat-client.js')) {
    if (s === './api.js') return { url: ${JSON.stringify(apiStub)}, shortCircuit: true };
    if (s === './wallet.js') return { url: ${JSON.stringify(walletStub)}, shortCircuit: true };
  }
  return next(s, c);
}`));
const chat = await import('../web/src/lib/chat-client.js');

const ABI = parseAbi(['function addressOf(string name) view returns (address)']);
const A = '0x' + '1a'.repeat(20);
const B = '0x' + '2b'.repeat(20);
const NAMES = '0x' + '6b'.repeat(20);
const httpError = (status, message) => Object.assign(new Error(message), { status });

test('a name is 5 to 10 characters a-z and 0-9, read in lower case; anything else is not a name', () => {
  assert.equal(chat.chatName(' ArNod07 '), 'arnod07');
  assert.equal(chat.chatName('abcde'), 'abcde');
  assert.equal(chat.chatName('abcdefghij'), 'abcdefghij');
  for (const t of ['', 'abcd', 'abcdefghijk', 'arn-d07', 'arnod 07', 'arnod07.oys', A, 'ärnod07']) assert.equal(chat.chatName(t), null, t);
});

test('on a web page the explorer resolves the name; 404 and a zero or mismatched answer send nothing', async () => {
  chat.pinNames(null);
  const asked = [];
  globalThis.__chatRpc = () => { throw new Error('the web page does not read the chain itself here'); };
  globalThis.__chatApi = async (p) => {
    asked.push(p);
    const name = new URL(p, 'https://x').searchParams.get('name');
    if (name === 'arnod07') return { name, address: A.toUpperCase().replace('0X', '0x') };
    if (name === 'zeroname') return { name, address: '0x' + '0'.repeat(40) };
    if (name === 'othername') return { name: 'arnod07', address: A };
    if (name === 'downname') throw httpError(502, 'Bad gateway');
    throw httpError(404, `The name ${name} is not registered or has expired.`);
  };
  // round 6 (NEW-services-02): the answer carries the warnings of the send screens too (none here)
  assert.deepEqual(await chat.resolveChatName('ArNod07'), { name: 'arnod07', address: A, warn: [] });
  assert.equal(asked[0], '/names/resolve?name=arnod07');
  await assert.rejects(chat.resolveChatName('nobody1'), (e) => e.code === 'name' && /nobody1 is not registered or has expired/.test(e.message));
  await assert.rejects(chat.resolveChatName('zeroname'), (e) => e.code === 'name' && /not registered/.test(e.message));
  await assert.rejects(chat.resolveChatName('othername'), (e) => e.code === 'name' && /othername is not registered/.test(e.message));
  await assert.rejects(chat.resolveChatName('downname'), (e) => e.code === 'name' && /cannot be checked right now/.test(e.message));
  await assert.rejects(chat.resolveChatName('ab'), (e) => e.code === 'name' && /5 to 10 characters/.test(e.message));
  // a found name is kept for a minute; one that did not resolve is asked again
  const before = asked.length;
  await chat.resolveChatName('arnod07');
  assert.equal(asked.length, before, 'kept for a minute');
  await assert.rejects(chat.resolveChatName('nobody1'));
  assert.equal(asked.length, before + 1, 'a name that did not resolve is asked again');
});

test('OysBio Wallet (pinNames) reads addressOf() of the pinned Names contract through its own node, never the explorer', async () => {
  chat.pinNames(NAMES.toUpperCase().replace('0X', '0x'));
  const calls = [];
  // round 6 (NEW-services-02): the wallet may ask the explorer for the warnings only; the address is the node's
  globalThis.__chatApi = async () => { throw new Error('the wallet does not take the address from the explorer'); };
  globalThis.__chatRpc = async (method, params) => {
    calls.push({ method, params });
    assert.equal(method, 'eth_call');
    assert.equal(params[0].to, NAMES);
    assert.equal(params[1], 'latest');
    const { args } = decodeFunctionData({ abi: ABI, data: params[0].data });
    if (args[0] === 'pinned1') return encodeFunctionResult({ abi: ABI, functionName: 'addressOf', result: B });
    if (args[0] === 'garbled') return '0x1234';
    if (args[0] === 'failing') throw new Error('node down');
    return encodeFunctionResult({ abi: ABI, functionName: 'addressOf', result: '0x' + '0'.repeat(40) });
  };
  assert.deepEqual(await chat.resolveChatName('Pinned1'), { name: 'pinned1', address: B, warn: [] });
  await assert.rejects(chat.resolveChatName('unknown1'), (e) => e.code === 'name' && /unknown1 is not registered or has expired/.test(e.message));
  await assert.rejects(chat.resolveChatName('garbled'), (e) => e.code === 'name' && /cannot be checked right now/.test(e.message));
  await assert.rejects(chat.resolveChatName('failing'), (e) => e.code === 'name' && /cannot be checked right now/.test(e.message));
  assert.equal(calls.length, 4);
  chat.pinNames('not an address');
  globalThis.__chatApi = async () => { throw httpError(404, 'no'); };
  await assert.rejects(chat.resolveChatName('webagain'), (e) => /webagain is not registered/.test(e.message), 'a bad pin falls back to the page rule');
});

test('the chat page resolves names everywhere a recipient is typed, and shows the address with the name', () => {
  const v = src('web/src/pages/Chat.vue');
  // one rule for a typed recipient: address, saved contact first, then an OysBio name read on the chain
  const rt = v.slice(v.indexOf('async function resolveTo('), v.indexOf('const contactList'));
  assert.ok(rt.indexOf('isAddress(t)') < rt.indexOf('contactList.value.find') && rt.indexOf('contactList.value.find') < rt.indexOf('chat.resolveChatName(t)'), rt);
  assert.match(v, /async function startNew\(\)[\s\S]{0,260}await resolveTo\(draftTo\.value\)/);
  assert.match(v, /async function sendQuick\(\)[\s\S]{0,900}to = await resolveTo\(typed\)/);
  assert.doesNotMatch(v, /chat\.sendPublic\(\{[^}]*to: to\.toLowerCase\(\)/, 'the resolved address is sent as it is');
  // group members, when made and when added, wait for every name first
  assert.match(v, /async function typedAddresses\(s, onCheck/);
  assert.match(v, /const members = await typedAddresses\(gForm\.value\.members, checkingName\)/);
  assert.match(v, /const add = await typedAddresses\(gAdd\.value, checkingName\);/);
  assert.doesNotMatch(v, /[^t] typedAddresses\(g/, 'no caller left without await');
  // ?to= takes an address or a name the chain resolves; never a saved contact name from a link
  const lt = v.slice(v.indexOf('async function linkedTo('), v.indexOf('async function linkedTo(') + 600);
  assert.match(lt, /chat\.resolveChatName\(to\)/);
  assert.doesNotMatch(lt, /contactList/);
  assert.match(v, /const to = await linkedTo\(\);\n\s*if \(g !== gen\) return;\n\s*if \(to\) pick\(to\);/);
  // the name is shown next to its address while the wallet asks, and in the conversation header
  assert.match(v, /Confirm the transaction in your wallet\$\{via\}/);
  assert.match(v, /data-test="chat-oysname"/);
  assert.match(v, /placeholder="0x… address or OysBio name"/);
  assert.match(v, /placeholder="New chat: address, OysBio name or contact"/);
  assert.match(v, /an OysBio name \(5 to 10 letters or digits\)/);
});

test('names typed by this user are the only OysBio names the page shows; nothing else labels a sender', () => {
  const v = src('web/src/pages/Chat.vue');
  assert.match(v, /const typedNames = ref\(\{\}\);/);
  // filled only after resolveChatName answered (round 6: through noteName, which keeps the name's warnings as well)
  const fills = v.match(/typedNames\.value = \{ \.\.\.typedNames\.value, \[r\.address\]: r\.name \};/g) || [];
  assert.equal(fills.length, 1);
  assert.equal([...v.matchAll(/typedNames\.value = /g)].length, 1);
  assert.match(v, /function noteName\(r\) \{\n\s*typedNames\.value = \{ \.\.\.typedNames\.value, \[r\.address\]: r\.name \};/);
  const notes = [...v.matchAll(/\bnoteName\(r\);/g)];
  assert.equal(notes.length, 3);
  for (const m of notes) {
    const before = v.slice(Math.max(0, m.index - 160), m.index);
    assert.match(before, /await chat\.resolveChatName\((t|p|to)\);\s*$/, before);
  }
  // never stored
  assert.doesNotMatch(v, /localStorage\.setItem\([^)]*typedNames/);
});
