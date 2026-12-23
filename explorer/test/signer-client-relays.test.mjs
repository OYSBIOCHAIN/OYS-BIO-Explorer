// Round 2 (24 Dec 2026): with SIGNER_SOCKET and NAMES_RELAY_SIGNER=on / CHAT_RELAY_SIGNER=on set, the names relay and the chat relay take their address from
// oysbio-keysigner (roles names-relay, chat-relay) and never open a key file; without it nothing changes. A fake signer on
// a unix socket stands in for the real one (signer/test/roles2.test.mjs has the real one).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { keccak256, concat, bytesToHex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';

const require = createRequire(import.meta.url);
const { createNames } = require('../lib/names-relay.js');
const { createChat } = require('../lib/chat.js');
const { DatabaseSync } = require('node:sqlite');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sgr-'));
function keystore(dir) {
  const key = generatePrivateKey();
  const salt = crypto.randomBytes(32);
  const iv = crypto.randomBytes(16);
  const dk = crypto.pbkdf2Sync(Buffer.from('pw'), salt, 1000, 32, 'sha256');
  const c = crypto.createCipheriv('aes-128-ctr', dk.subarray(0, 16), iv);
  const ct = Buffer.concat([c.update(Buffer.from(key.slice(2), 'hex')), c.final()]);
  const mac = keccak256(concat([bytesToHex(dk.subarray(16, 32)), bytesToHex(ct)])).slice(2);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'UTC--test'), JSON.stringify({ version: 3, crypto: {
    cipher: 'aes-128-ctr', ciphertext: ct.toString('hex'), cipherparams: { iv: iv.toString('hex') },
    kdf: 'pbkdf2', kdfparams: { c: 1000, dklen: 32, prf: 'hmac-sha256', salt: salt.toString('hex') }, mac,
  } }));
  fs.writeFileSync(path.join(dir, 'password.txt'), 'pw');
  return privateKeyToAccount(key).address;
}

const NAMES = '0x6983f4c0054bb241ff9fa9460a9633c3bbad5bfd';
const CHAT = '0x19e974916bc8fc45df746afd141d7ebbd6b2a4bc';
const ROOT = tmp();
const OLD = { 'names-relay': keystore(path.join(ROOT, 'keys', 'testnet', 'names-relay')), 'chat-relay': keystore(path.join(ROOT, 'keys', 'testnet', 'chat-relay')) };

const run = tmp();
const SOCK = path.join(run, 'signer.sock');
const ADDR = { 'names-relay': privateKeyToAccount(generatePrivateKey()).address, 'chat-relay': privateKeyToAccount(generatePrivateKey()).address };
fs.writeFileSync(path.join(run, 'addresses.json'), JSON.stringify({ roles: Object.fromEntries(Object.entries(ADDR).map(([k, a]) => [k, { address: a, chainId: 69798 }])) }));
const run2 = tmp(); // a signer without these two roles
fs.writeFileSync(path.join(run2, 'addresses.json'), JSON.stringify({ roles: { faucet: { address: ADDR['names-relay'], chainId: 69798 } } }));

const seen = [];
let chatReply = null; // null: a good answer; otherwise { status, body }
const HASH1 = '0x' + 'c1'.repeat(32);
const fake = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
  seen.push({ url: req.url, body });
  const r = req.url.includes('chat-relay') && chatReply ? chatReply : { status: 200, body: { hash: req.url.includes('chat-relay') ? HASH1 : '0x' + 'ab'.repeat(32), nonce: 0, gas: '130000', maxFeePerGas: '3000000000' } };
  res.writeHead(r.status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(r.body));
});
await new Promise((ok) => fake.listen(SOCK, ok));
after(() => new Promise((ok) => fake.close(() => ok())));

const network = { name: 'testnet', testnet: true, chainId: 69798, symbol: 'tOYS', blockPeriodSeconds: 3 };
const httpError = (status, message) => Object.assign(new Error(message), { status });
const contracts = { contracts: { OysBioNames: { address: NAMES }, OysBioChat: { address: CHAT, block: 1 } } };
const common = (env, { logs = [], rpc = async (m) => { throw new Error(`no node (${m})`); } } = {}) => ({
  NETWORK: 'testnet', network, ROOT, DATA_DIR: tmp(), db: new DatabaseSync(':memory:'), rpc,
  systemContracts: () => contracts, envFor: (k) => env[k] || '', httpError, rateLimit: () => {}, readJson: async (r) => r.body,
  clientIp: () => '127.0.0.1', clientKey: () => '127.0.0.1', log: (m) => logs.push(m),
});
function watchFs(fn) {
  const opened = [];
  const names = ['readFileSync', 'readdirSync', 'openSync', 'statSync', 'existsSync'];
  const real = Object.fromEntries(names.map((k) => [k, fs[k]]));
  for (const k of names) fs[k] = function (p, ...a) { opened.push(String(p)); return real[k].call(this, p, ...a); };
  try { return { out: fn(), opened }; } finally { Object.assign(fs, real); }
}
const keysTouched = (opened) => opened.filter((p) => p.startsWith(path.join(ROOT, 'keys')));
const chatAddress = (chat, logs) => { chat.start(); chat.stop(); const l = logs.find((m) => m.startsWith('Chat relay on: ')); return l ? l.slice(15, 57) : null; };

test('SIGNER_SOCKET set: the names relay and the chat relay use the signer addresses and open no key file', () => {
  const env = { SIGNER_SOCKET: SOCK, NAMES_RELAY_SIGNER: 'on', CHAT_RELAY_SIGNER: 'on' };
  const logs = [];
  const { out, opened } = watchFs(() => ({ names: createNames(common(env)), chat: createChat(common(env, { logs })) }));
  assert.deepEqual(keysTouched(opened), []);
  assert.equal(out.names.address, ADDR['names-relay']);
  assert.equal(chatAddress(out.chat, logs), ADDR['chat-relay']);
});

test('SIGNER_SOCKET not set: both relays open their keystores as before (behaviour unchanged)', () => {
  const logs = [];
  const names = createNames(common({}));
  const chat = createChat(common({}, { logs }));
  assert.equal(names.address, OLD['names-relay']);
  assert.equal(chatAddress(chat, logs), OLD['chat-relay']);
});

test('SIGNER_SOCKET alone (the faucet switched to the signer): both relays still open their own keys, nothing changes for them', () => {
  const logs = [];
  const names = createNames(common({ SIGNER_SOCKET: SOCK }));
  const chat = createChat(common({ SIGNER_SOCKET: SOCK }, { logs }));
  assert.equal(names.address, OLD['names-relay']);
  assert.equal(chatAddress(chat, logs), OLD['chat-relay']);
});

test('SIGNER_SOCKET set but the role is missing: that relay is off, and still no key is opened', () => {
  const env = { SIGNER_SOCKET: run2 + '/signer.sock', NAMES_RELAY_SIGNER: 'on', CHAT_RELAY_SIGNER: 'on' };
  const logs = [];
  const { out, opened } = watchFs(() => ({ names: createNames(common(env)), chat: createChat(common(env, { logs })) }));
  assert.deepEqual(keysTouched(opened), []);
  assert.equal(out.names.address, null);
  assert.equal(out.chat.metrics().relay, false);
  // NAMES_RELAY=off / CHAT_RELAY=off still win over the signer
  const off = { SIGNER_SOCKET: SOCK, NAMES_RELAY_SIGNER: 'on', CHAT_RELAY_SIGNER: 'on', NAMES_RELAY: 'off', CHAT_RELAY: 'off' };
  assert.equal(createNames(common(off)).address, null);
  assert.equal(createChat(common(off)).metrics().relay, false);
});

test('names relay: a commitment goes to the signer (no raw transaction to the node); a signer refusal is a busy relay', async () => {
  const calls = [];
  const rpc = async (m) => {
    calls.push(m);
    if (m === 'eth_estimateGas') return '0xc350';
    if (m === 'eth_getTransactionCount') return '0x0';
    if (m === 'eth_gasPrice') return '0x3b9aca00';
    if (m === 'eth_getBalance') return '0x' + (10n ** 20n).toString(16);
    if (m === 'eth_getTransactionReceipt') return null;
    throw new Error('unexpected ' + m);
  };
  const names = createNames(common({ SIGNER_SOCKET: SOCK, NAMES_RELAY_SIGNER: 'on' }, { rpc }));
  const owner = '0x00000000000000000000000000000000000beef1';
  const commitment = '0x' + '44'.repeat(32);
  const before = seen.length;
  const out = await names.apiCommit({ body: { owner, commitment } });
  assert.equal(out.txHash, '0x' + 'ab'.repeat(32));
  const s = seen.slice(before);
  assert.equal(s.length, 1);
  assert.equal(s[0].url, '/v1/role/names-relay/send');
  assert.equal(s[0].body.from, ADDR['names-relay']);
  assert.equal(s[0].body.chainId, 69798);
  assert.equal(s[0].body.to.toLowerCase(), NAMES);
  assert.equal(s[0].body.value, '0');
  assert.equal(s[0].body.data.slice(0, 10), '0xf14fcbc8');
  assert.equal(calls.includes('eth_sendRawTransaction'), false);
  assert.equal(s[0].body.nonce, undefined, 'the names relay never pins a nonce');
});

test('chat relay: a batch goes to the signer; a node error after signing keeps the batch open and the next signing pins the same nonce and gas', async () => {
  let latest = 0n;
  let receipt = null;
  const rpc = async (m) => {
    if (m === 'eth_gasPrice') return '0x3b9aca00';
    if (m === 'eth_getBalance') return '0x' + (10n ** 20n).toString(16);
    if (m === 'eth_getTransactionCount') return '0x' + latest.toString(16);
    if (m === 'eth_getTransactionReceipt') return receipt;
    if (m === 'eth_getTransactionByHash') return null;
    throw new Error('unexpected ' + m);
  };
  const logs = [];
  const chat = createChat(common({ SIGNER_SOCKET: SOCK, CHAT_RELAY_SIGNER: 'on', CHAT_MINED_SECONDS: '2', CHAT_RESEND_SECONDS: '1' }, { rpc, logs }));
  const q = chat._test.queue;
  const job = (n) => ({ id: 'j' + n, data: '0x' + String(n).padStart(2, '0').repeat(40), h: 'h' + n });
  // 1) a good answer: sent by the signer, mined, landed
  chatReply = null;
  receipt = { blockNumber: '0x5', status: '0x1' };
  q.push(job(1));
  let before = seen.length;
  await chat._test.flush();
  let s = seen.slice(before);
  assert.equal(s.length, 1);
  assert.equal(s[0].url, '/v1/role/chat-relay/send');
  assert.equal(s[0].body.from, ADDR['chat-relay']);
  assert.equal(s[0].body.to.toLowerCase(), CHAT);
  assert.equal(s[0].body.data.slice(0, 10), '0x1cd1a076');
  assert.equal(s[0].body.nonce, undefined);
  assert.equal(chat._test.state().posted, 1);
  // 2) the node fails after the signer signed: 502 with hash, nonce, gas; the batch waits, not given up
  receipt = null;
  chatReply = { status: 502, body: { error: 'connection lost', code: 'rpc', hash: '0x' + 'd2'.repeat(32), nonce: 1, gas: '150000' } };
  q.push(job(2));
  await chat._test.flush();
  assert.equal(chat._test.state().waiting, '0x' + 'd2'.repeat(32));
  assert.equal(chat._test.state().nonce, 1);
  // 3) it left the node without a block: signed again through the signer in the same slot with the same gas
  latest = 1n;
  chatReply = null;
  await new Promise((ok) => setTimeout(ok, 1100));
  before = seen.length;
  await chat._test.flush();
  s = seen.slice(before);
  assert.equal(s.length, 1);
  assert.equal(s[0].body.nonce, 1);
  assert.equal(s[0].body.gas, '150000');
  assert.equal(chat._test.state().signed, 2);
  // 4) the signer refuses (its day budget): back in the queue as with a high gas price, nothing given up
  receipt = { blockNumber: '0x6', status: '0x1' };
  await chat._test.flush(); // the waiting batch lands
  assert.equal(chat._test.state().posted, 2);
  receipt = null;
  chatReply = { status: 429, body: { error: 'the day budget would be passed', code: 'over-day-cap' } };
  q.push(job(3));
  await chat._test.flush();
  assert.equal(q.length, 1, 'back in the queue');
  assert.equal(chat._test.state().waiting, null);
  chatReply = null;
});
