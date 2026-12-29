import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeEventTopics } from 'viem';
import { MULTISEND_ABI, beforeSending, findPaid } from '../web/src/lib/multisend-core.js';

const H = '0x' + 'ab'.repeat(32);
test('a batch is sent again only when the chain has said that it was not paid', () => {
  assert.equal(beforeSending({}), 'send');
  assert.equal(beforeSending({ hash: H, receipt: undefined, pending: null, log: null }), 'unsure', 'no answer for the receipt');
  assert.equal(beforeSending({ hash: H, receipt: null, pending: undefined, log: null }), 'unsure', 'no answer for the transaction');
  assert.equal(beforeSending({ hash: H, receipt: null, pending: null, log: undefined }), 'unsure', 'no answer for the event');
  assert.equal(beforeSending({ hash: H, receipt: null, pending: {}, log: null }), 'wait');
  assert.equal(beforeSending({ hash: H, receipt: { blockNumber: '0x1', status: '0x1' }, pending: null, log: null }), 'settle');
  assert.equal(beforeSending({ hash: H, receipt: { blockNumber: '0x1', status: '0x0' }, pending: null, log: null }), 'resend');
  assert.equal(beforeSending({ hash: H, receipt: null, pending: null, log: null }), 'confirm', 'dropped: the wallet may still send it');
  assert.equal(beforeSending({ hash: H, receipt: null, pending: null, log: null, sure: true }), 'send');
  assert.equal(beforeSending({ asked: true, log: null, sure: true }), 'send');
  // the second Continue looks at the chain again: what was confirmed in the wallet meanwhile is not paid twice
  assert.equal(beforeSending({ asked: true, log: {}, sure: true }), 'paid');
  assert.equal(beforeSending({ asked: true, log: undefined, sure: true }), 'unsure');
  assert.equal(beforeSending({ hash: H, receipt: null, pending: {}, log: null, sure: true }), 'wait');
  assert.equal(beforeSending({ hash: H, receipt: null, pending: null, log: {} }), 'paid', 'replaced by the wallet with another hash');
  assert.equal(beforeSending({ asked: true, log: {} }), 'paid', 'reload while the wallet was open, then confirmed');
  assert.equal(beforeSending({ asked: true, log: null }), 'confirm');
  assert.equal(beforeSending({ asked: true, log: undefined }), 'unsure');
});

test('findPaid asks for the event of this batch and sender, in steps, and never takes an error for "not paid"', async () => {
  const contract = '0x' + '11'.repeat(20), sender = '0x' + 'Aa'.repeat(20), batchId = '0x' + '22'.repeat(32);
  const asked = [];
  const rpc = (found) => async (m, [f]) => {
    if (m === 'eth_blockNumber') return '0x2ee0'; // 12000
    asked.push([Number(f.fromBlock), Number(f.toBlock)]);
    assert.deepEqual(f.topics, encodeEventTopics({ abi: MULTISEND_ABI, eventName: 'BatchDispersed', args: { batchId, sender: '0x' + 'aa'.repeat(20) } }).slice(0, 3));
    return found && Number(f.fromBlock) <= found && found <= Number(f.toBlock) ? [{ transactionHash: H }] : [];
  };
  const q = { contract, batchId, sender, fromBlock: 100 };
  assert.equal(await findPaid(rpc(0), q), null);
  assert.deepEqual(asked, [[100, 5099], [5100, 10099], [10100, 12000]]);
  assert.equal((await findPaid(rpc(10099), q)).transactionHash, H);
  await assert.rejects(findPaid(async (m) => { if (m === 'eth_blockNumber') return '0x2ee0'; throw new Error('429'); }, q), /429/);
  await assert.rejects(findPaid(async (m) => (m === 'eth_blockNumber' ? '0x2ee0' : null), q), /no usable answer/);
  for (const fromBlock of [undefined, null, NaN, '100', -1, 1.5]) await assert.rejects(findPaid(rpc(10099), { ...q, fromBlock }), /fromBlock must be/, String(fromBlock));
  assert.equal((await findPaid(rpc(10099), { ...q, fromBlock: 100n })).transactionHash, H);
});
