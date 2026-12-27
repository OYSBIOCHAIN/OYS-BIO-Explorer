// explorer/lib/bridge.js with both chains simulated: which registries switch the bridge on, transfers in both
// directions joined to their deliveries in either order, backing and fees, and the input checks of the API.
//   node --test test/bridge.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { encodeEventTopics, encodeAbiParameters, encodeFunctionResult, decodeFunctionData, parseAbi, parseEther, pad } from 'viem';

const require = createRequire(import.meta.url);
const { createBridge } = require('../lib/bridge.js');

const ROUTER = parseAbi([
  'event SentTransferRemote(uint32 indexed destination, bytes32 indexed recipient, uint256 amountOrId)',
  'function totalSupply() view returns (uint256)',
  'function balanceOf(address) view returns (uint256)',
  'function quoteTransferRemote(uint32 destination, bytes32 recipient, uint256 amount) view returns ((address token, uint256 amount)[])',
]);
const MAILBOX = parseAbi(['event DispatchId(bytes32 indexed messageId)', 'event ProcessId(bytes32 indexed messageId)', 'function delivered(bytes32) view returns (bool)']);
const A = (n) => '0x' + n.repeat(40).slice(0, 40);
const LOCAL = { chainId: 69798, mailbox: A('1'), router: A('2') };
const REMOTE = { chainId: 11155111, mailbox: A('3'), router: A('4') };
const USER = A('a');
const ZERO = '0x0000000000000000000000000000000000000000';

function chain(side) {
  const c = { side, head: 1000, logs: [], txs: {}, supply: 0n, balances: {}, delivered: new Set(), quote: [], gasPrice: 1000000000n };
  c.rpc = async (method, params) => {
    // continuous audit 25 Dec 2026 (L2): the remote RPC is asked for its chain ID before it is used
    if (method === 'eth_chainId') return '0x' + (side === 'local' ? LOCAL.chainId : REMOTE.chainId).toString(16);
    if (method === 'eth_blockNumber') return '0x' + c.head.toString(16);
    if (method === 'eth_gasPrice') return '0x' + c.gasPrice.toString(16);
    if (method === 'eth_getBlockByNumber') return { timestamp: '0x' + (1795000000 + parseInt(params[0], 16) * 3).toString(16) };
    if (method === 'eth_getTransactionByHash') return { from: c.txs[params[0]] || USER };
    if (method === 'eth_getBalance') return '0x' + (c.balances[params[0].toLowerCase()] || 0n).toString(16);
    if (method === 'eth_getLogs') {
      const f = params[0];
      const from = parseInt(f.fromBlock, 16);
      const to = parseInt(f.toBlock, 16);
      const addrs = [].concat(f.address).map((x) => x.toLowerCase());
      return c.logs.filter((l) => l.n >= from && l.n <= to && addrs.includes(l.address) && l.topics[0] === f.topics[0])
        .map((l) => ({ ...l, blockNumber: '0x' + l.n.toString(16), logIndex: '0x' + l.i.toString(16) }));
    }
    if (method === 'eth_call') {
      const { to, data } = params[0];
      if (to.toLowerCase() === (side === 'local' ? LOCAL.mailbox : REMOTE.mailbox)) {
        const d = decodeFunctionData({ abi: MAILBOX, data });
        return encodeFunctionResult({ abi: MAILBOX, functionName: 'delivered', result: c.delivered.has(d.args[0]) });
      }
      const d = decodeFunctionData({ abi: ROUTER, data });
      if (d.functionName === 'totalSupply') return encodeFunctionResult({ abi: ROUTER, functionName: 'totalSupply', result: c.supply });
      if (d.functionName === 'balanceOf') return encodeFunctionResult({ abi: ROUTER, functionName: 'balanceOf', result: c.balances[d.args[0].toLowerCase()] || 0n });
      if (d.functionName === 'quoteTransferRemote') return encodeFunctionResult({ abi: ROUTER, functionName: 'quoteTransferRemote', result: c.quote(d.args[2]) });
    }
    throw new Error(`unexpected ${method}`);
  };
  // a transfer leaving this chain: SentTransferRemote of the router, then DispatchId of the mailbox, same transaction
  c.send = (n, tx, destination, recipient, amount, id, router, mailbox) => {
    c.logs.push({ n, i: 1, address: router, transactionHash: tx, topics: encodeEventTopics({ abi: ROUTER, eventName: 'SentTransferRemote', args: { destination, recipient: pad(recipient, { size: 32 }) } }), data: encodeAbiParameters([{ type: 'uint256' }], [amount]) });
    c.logs.push({ n, i: 2, address: mailbox, transactionHash: tx, topics: encodeEventTopics({ abi: MAILBOX, eventName: 'DispatchId', args: { messageId: id } }), data: '0x' });
  };
  c.process = (n, tx, id, mailbox) => {
    c.logs.push({ n, i: 3, address: mailbox, transactionHash: tx, topics: encodeEventTopics({ abi: MAILBOX, eventName: 'ProcessId', args: { messageId: id } }), data: '0x' });
    c.delivered.add(id);
  };
  return c;
}

function setup(bridgeOverride) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT);');
  const L = chain('local');
  const R = chain('remote');
  L.quote = () => [{ token: ZERO, amount: 0n }, { token: LOCAL.router, amount: 0n }, { token: LOCAL.router, amount: 0n }];
  R.quote = (amount) => [{ token: ZERO, amount: 7n }, { token: ZERO, amount }, { token: ZERO, amount: 0n }];
  const reg = {
    bridge: {
      status: 'live', name: 'test bridge',
      local: { mailbox: LOCAL.mailbox, deployBlock: 900 },
      remote: { chainId: REMOTE.chainId, name: 'Sepolia', symbol: 'ETH', explorer: 'https://sepolia.etherscan.io', rpc: ['https://remote.example'], mailbox: REMOTE.mailbox, deployBlock: 900 },
      routes: [{ symbol: 'sepETH', remoteSymbol: 'ETH', kind: 'native', decimals: 18, local: LOCAL.router, remote: REMOTE.router }],
      relayer: A('5'),
      ...bridgeOverride,
    },
  };
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://remote.example');
    const q = JSON.parse(init.body);
    try { return { json: async () => ({ result: await R.rpc(q.method, q.params) }) }; } catch (e) { return { json: async () => ({ error: { message: e.message } }) }; }
  };
  const httpError = (code, message) => Object.assign(new Error(message), { code });
  const bridge = createBridge({ db, rpc: L.rpc, systemContracts: () => reg, network: { chainId: LOCAL.chainId, name: 'OysBio Chain Testnet', symbol: 'tOYS', testnet: true }, httpError, log: () => {} });
  return { db, L, R, reg, bridge };
}

test('the bridge is on only with a live, complete registry entry and an https remote RPC', async () => {
  const off = [
    { status: 'planned' },
    { routes: [] },
    { local: { mailbox: 'x' } },
    { remote: { chainId: 11155111, mailbox: REMOTE.mailbox, rpc: ['http://plain.example'] } },
  ];
  for (const o of off) {
    const { bridge } = setup(o);
    assert.equal(bridge.config(), null, JSON.stringify(o));
    assert.equal((await bridge.apiInfo()).enabled, false);
  }
  assert.ok(setup().bridge.config());
});

test('transfers in both directions are joined to their deliveries, whichever chain is read first', async () => {
  const { L, R, bridge } = setup();
  const idOut = '0x' + 'b1'.repeat(32);
  const idIn = '0x' + 'c2'.repeat(32);
  // out: dispatched here, delivered there
  L.send(950, '0x' + '01'.repeat(32), REMOTE.chainId, USER, parseEther('0.4'), idOut, LOCAL.router, LOCAL.mailbox);
  R.process(960, '0x' + '02'.repeat(32), idOut, REMOTE.mailbox);
  // in: dispatched there, delivered here; the delivery here is read before the dispatch there
  R.send(970, '0x' + '03'.repeat(32), LOCAL.chainId, USER, parseEther('1'), idIn, REMOTE.router, REMOTE.mailbox);
  L.process(980, '0x' + '04'.repeat(32), idIn, LOCAL.mailbox);
  L.supply = parseEther('0.6');
  R.balances[REMOTE.router] = parseEther('0.6');
  const info = await bridge.apiInfo();
  assert.equal(info.enabled, true);
  assert.equal(info.totals.transfers, 2);
  assert.equal(info.totals.delivered, 2);
  const out = info.recent.find((t) => t.id === idOut);
  const inn = info.recent.find((t) => t.id === idIn);
  assert.equal(out.direction, 'out');
  assert.equal(out.amount, '0.4');
  assert.equal(out.deliveredTx, '0x' + '02'.repeat(32));
  assert.equal(inn.direction, 'in');
  assert.equal(inn.amount, '1');
  assert.equal(inn.recipient, USER);
  assert.equal(inn.deliveredTx, '0x' + '04'.repeat(32));
  assert.equal(info.routes[0].backed, true);
  // fees: the native quotes minus the amount itself on the lock side; only the gas quote on the burn side
  assert.equal(info.routes[0].fee.in, '7');
  assert.equal(info.routes[0].fee.out, '0');
});

test('a transfer not yet delivered shows as on its way; more issued than locked shows as under-backed', async () => {
  const { L, R, bridge } = setup();
  const id = '0x' + 'd3'.repeat(32);
  L.send(950, '0x' + '05'.repeat(32), REMOTE.chainId, USER, parseEther('2'), id, LOCAL.router, LOCAL.mailbox);
  L.supply = parseEther('3');
  R.balances[REMOTE.router] = parseEther('1');
  const info = await bridge.apiInfo();
  assert.equal(info.recent[0].delivered, false);
  assert.equal(info.routes[0].backed, false);
  const m = await bridge.apiMessage(id);
  assert.equal(m.found, true);
  assert.equal(m.delivered, false);
});

test('a message that is not indexed yet is still answered from the destination mailbox', async () => {
  const { R, bridge } = setup();
  const id = '0x' + 'e4'.repeat(32);
  R.delivered.add(id);
  const m = await bridge.apiMessage(id.toUpperCase().replace('0X', '0x'));
  assert.equal(m.found, false);
  assert.equal(m.delivered, true);
});

test('bad input is refused with 400; accounts show both balances and their transfers', async () => {
  const { L, R, bridge } = setup();
  for (const bad of ['0x12', 'x'.repeat(66), '', '0x' + 'g'.repeat(64)]) await assert.rejects(bridge.apiMessage(bad), (e) => e.code === 400);
  for (const bad of ['0x12', 'nope', '0x' + 'z'.repeat(40)]) await assert.rejects(bridge.apiAccount(bad), (e) => e.code === 400);
  L.balances[USER] = parseEther('0.25');
  R.balances[USER] = parseEther('0.75');
  const a = await bridge.apiAccount(USER.toUpperCase().replace('0X', '0x'));
  assert.equal(a.local.sepETH, '0.25');
  assert.equal(a.remote.native, '0.75');
});

test('a new route in the registry clears the index of the old one', async () => {
  const { L, reg, bridge } = setup();
  L.send(950, '0x' + '06'.repeat(32), REMOTE.chainId, USER, 1n, '0x' + 'f5'.repeat(32), LOCAL.router, LOCAL.mailbox);
  assert.equal((await bridge.apiInfo()).totals.transfers, 1);
  reg.bridge = { ...reg.bridge, routes: [{ ...reg.bridge.routes[0], local: A('6') }] };
  await bridge.refresh();
  const info = await bridge.apiMessage('0x' + 'f5'.repeat(32));
  assert.equal(info.found, false);
});

test('a delivery seen by a message lookup shows in the page data at once, not after the cache time', async () => {
  const { L, R, bridge } = setup();
  const id = '0x' + 'a7'.repeat(32);
  L.send(950, '0x' + '07'.repeat(32), REMOTE.chainId, USER, 5n, id, LOCAL.router, LOCAL.mailbox);
  assert.equal((await bridge.apiInfo()).recent[0].delivered, false);
  R.head = 1010;
  R.process(1005, '0x' + '08'.repeat(32), id, REMOTE.mailbox);
  assert.equal((await bridge.apiMessage(id)).delivered, true);
  const info = await bridge.apiInfo();
  assert.equal(info.recent[0].delivered, true);
  assert.equal(info.totals.delivered, 1);
});

test('health per direction: ok with gas, down without gas on the destination side, slow when a transfer waits, low near empty', async () => {
  const { L, R, bridge } = setup();
  const relayer = A('5');
  L.balances[relayer] = parseEther('10');
  R.balances[relayer] = parseEther('10');
  let h = (await bridge.apiInfo()).health;
  assert.equal(h.in.state, 'ok');
  assert.equal(h.out.state, 'ok');
  assert.equal(h.out.deliveriesLeft, 9999);
  // out of gas on the remote chain: transfers out wait, transfers in are not affected
  const s2 = setup();
  s2.L.balances[relayer] = parseEther('10');
  s2.R.balances[relayer] = 0n;
  h = (await s2.bridge.apiInfo()).health;
  assert.equal(h.in.state, 'ok');
  assert.equal(h.out.state, 'down');
  assert.match(h.out.note, /out of gas/);
  // near empty at 1 gwei: 0.005 ETH / (400,000 gas x 1 gwei) = 12 deliveries
  const s3 = setup();
  s3.L.balances[relayer] = parseEther('10');
  s3.R.balances[relayer] = parseEther('0.005');
  h = (await s3.bridge.apiInfo()).health;
  assert.equal(h.out.state, 'low');
  assert.equal(h.out.deliveriesLeft, 12);
  // a quiet chain at 16 wei is valued at the 0.1 gwei floor, not at 16 wei
  s3.R.gasPrice = 16n;
  const s4 = setup();
  s4.L.balances[relayer] = parseEther('10');
  s4.R.balances[relayer] = parseEther('0.0005');
  s4.R.gasPrice = 16n;
  h = (await s4.bridge.apiInfo()).health;
  assert.equal(h.out.deliveriesLeft, 12);
  assert.equal(h.out.state, 'low');
  // a transfer out not delivered for long (block times of the simulated chain are days ago)
  const s5 = setup();
  s5.L.balances[relayer] = parseEther('10');
  s5.R.balances[relayer] = parseEther('10');
  s5.L.send(950, '0x' + '09'.repeat(32), REMOTE.chainId, USER, 1n, '0x' + 'b8'.repeat(32), LOCAL.router, LOCAL.mailbox);
  h = (await s5.bridge.apiInfo()).health;
  assert.equal(h.out.state, 'slow');
  assert.equal(h.out.pending, 1);
  assert.equal(h.in.state, 'ok');
  void L; void R;
});

test('under-backed pauses both directions; the swap bridge of a route is passed on only when it is an address', async () => {
  const relayer = A('5');
  const s1 = setup();
  s1.L.balances[relayer] = parseEther('10');
  s1.R.balances[relayer] = parseEther('10');
  s1.L.supply = parseEther('2');
  s1.R.balances[REMOTE.router] = parseEther('1');
  const h = (await s1.bridge.apiInfo()).health;
  assert.equal(h.in.state, 'down');
  assert.equal(h.out.state, 'down');
  const s2 = setup({ routes: [{ symbol: 'sepETH', remoteSymbol: 'ETH', kind: 'native', decimals: 18, local: LOCAL.router, remote: REMOTE.router, swapBridge: { address: A('7').toUpperCase().replace('0X', '0x') } }] });
  assert.equal((await s2.bridge.apiInfo()).routes[0].swapBridge, A('7'));
  const s3 = setup({ routes: [{ symbol: 'sepETH', remoteSymbol: 'ETH', kind: 'native', decimals: 18, local: LOCAL.router, remote: REMOTE.router, swapBridge: { address: 'nope' } }] });
  assert.equal((await s3.bridge.apiInfo()).routes[0].swapBridge, null);
  assert.equal((await setup().bridge.apiInfo()).routes[0].swapBridge, null);
});

// OYS-1009 (23 Dec 2026): a collateral route reads balanceOf(router) of its token; a route of an unknown kind pauses
test('OYS-1009: collateral routes read the locked token; unknown kinds pause instead of reading as fine', async () => {
  const relayer = A('5');
  const TOKEN = A('8');
  const col = { symbol: 'tUSDC', remoteSymbol: 'USDC', kind: 'collateral', decimals: 18, local: LOCAL.router, remote: REMOTE.router, remoteToken: TOKEN };
  const s1 = setup({ routes: [col] });
  s1.L.balances[relayer] = parseEther('10');
  s1.R.balances[relayer] = parseEther('10');
  const seen = [];
  const inner = s1.R.rpc;
  s1.R.rpc = async (m, p) => { if (m === 'eth_call') seen.push(p[0].to.toLowerCase()); return inner(m, p); };
  s1.L.supply = parseEther('2');
  s1.R.balances[REMOTE.router] = parseEther('1'); // balanceOf(router) on the token
  let info = await s1.bridge.apiInfo();
  assert.ok(seen.includes(TOKEN), 'balanceOf is asked of the locked token');
  assert.equal(info.routes[0].locked, '1');
  assert.equal(info.routes[0].backed, false);
  assert.equal(info.health.in.state, 'down');
  const s2 = setup({ routes: [{ ...col }] });
  s2.L.balances[relayer] = parseEther('10');
  s2.R.balances[relayer] = parseEther('10');
  s2.L.supply = parseEther('1');
  s2.R.balances[REMOTE.router] = parseEther('3');
  info = await s2.bridge.apiInfo();
  assert.equal(info.routes[0].backed, true);
  assert.equal(info.health.in.state, 'ok');
  // a kind this server cannot read: paused, with its own note
  const s3 = setup({ routes: [{ ...col, kind: '', remoteToken: undefined }] });
  s3.L.balances[relayer] = parseEther('10');
  s3.R.balances[relayer] = parseEther('10');
  info = await s3.bridge.apiInfo();
  assert.equal(info.routes[0].backed, false);
  assert.equal(info.health.out.state, 'down');
  assert.match(info.health.out.note, /cannot be read/);
});
