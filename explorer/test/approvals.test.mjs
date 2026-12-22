import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { scanApprovals, TOPIC_APPROVAL, TOPIC_APPROVAL_ALL } = require('../lib/approvals.js');

const OWNER = '0x' + 'ab'.repeat(20);
const word = (a) => '0x' + a.slice(2).toLowerCase().padStart(64, '0');
const TOKEN = '0x' + '11'.repeat(20);
const NFT = '0x' + '22'.repeat(20);
const SPENDER = '0x' + '33'.repeat(20);
const OPERATOR = '0x' + '44'.repeat(20);

function node(logsByBlock) {
  const calls = [];
  const rpc = async (method, [f]) => {
    assert.equal(method, 'eth_getLogs');
    calls.push(f);
    const from = parseInt(f.fromBlock, 16);
    const to = parseInt(f.toBlock, 16);
    assert.deepEqual(f.topics[0].sort(), [TOPIC_APPROVAL, TOPIC_APPROVAL_ALL].sort());
    assert.equal(f.topics[1], word(OWNER));
    return logsByBlock.filter((l) => parseInt(l.blockNumber, 16) >= from && parseInt(l.blockNumber, 16) <= to);
  };
  return { rpc, calls };
}
const log = (block, address, topics) => ({ blockNumber: '0x' + block.toString(16), address, topics });

test('approvals: ERC-20 allowances and approval-for-all are found across the whole chain in chunks, newest first', async () => {
  const { rpc, calls } = node([
    log(10, TOKEN, [TOPIC_APPROVAL, word(OWNER), word(SPENDER)]),
    log(260000, TOKEN, [TOPIC_APPROVAL, word(OWNER), word(SPENDER)]),
    log(300000, NFT, [TOPIC_APPROVAL_ALL, word(OWNER), word(OPERATOR)]),
  ]);
  const r = await scanApprovals({ rpc, owner: OWNER, head: 600000 });
  assert.equal(calls.length, 3, '600,001 blocks in chunks of 250,000');
  assert.equal(r.complete, true);
  assert.deepEqual(r.approvals, [
    { kind: 'all', token: NFT, spender: OPERATOR, lastBlock: 300000 },
    { kind: 'token', token: TOKEN, spender: SPENDER, lastBlock: 260000 },
  ]);
});

test('approvals: single-NFT approvals (4 topics), other owners, broken topics and bad addresses are ignored', async () => {
  const other = '0x' + 'cd'.repeat(20);
  const { rpc } = node([
    log(5, NFT, [TOPIC_APPROVAL, word(OWNER), word(SPENDER), '0x' + '0'.repeat(63) + '7']),
    log(6, TOKEN, [TOPIC_APPROVAL, word(other), word(SPENDER)]),
    log(7, TOKEN, [TOPIC_APPROVAL, word(OWNER), '0x' + 'ff'.repeat(32)]),
    log(8, 'not-an-address', [TOPIC_APPROVAL, word(OWNER), word(SPENDER)]),
    log(9, TOKEN, ['0x' + '12'.repeat(32), word(OWNER), word(SPENDER)]),
  ]);
  const r = await scanApprovals({ rpc, owner: OWNER, head: 100 });
  assert.deepEqual(r.approvals, []);
});

test('approvals: the list is capped and says when the scan stopped early', async () => {
  const many = Array.from({ length: 30 }, (_, i) => log(i, TOKEN, [TOPIC_APPROVAL, word(OWNER), word('0x' + (i + 1).toString(16).padStart(40, '0'))]));
  const { rpc } = node(many);
  const r = await scanApprovals({ rpc, owner: OWNER, head: 1000, step: 10, max: 10 });
  assert.equal(r.approvals.length, 10);
  assert.equal(r.complete, false);
  assert.equal(r.scannedTo, 1000, "later ranges are still read (E3, 22 Dec evening), only for indexed tokens");
});
