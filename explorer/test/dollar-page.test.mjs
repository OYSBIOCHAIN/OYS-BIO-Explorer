// The exchange page of the OysBio Dollar: where money goes, what is refused, and how amounts are read.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BASE, DOLLAR, RESERVE, USDC, giveBack, money, payIn, plainMoney, problem, toUnits } from '../web/src/lib/dollar.js';
const ME = '0x00000000000000000000000000000000000000A1', w = (x) => x.toString(16).padStart(64, '0');
test('the two transactions', () => {
  assert.deepEqual([DOLLAR, RESERVE, USDC, BASE.chainId], ['0x2BEE127ECB52c13183c426657253dA8848407175', '0x492FCAA2174e93C0d7Fd0cc7D75521aFA57756Fa', '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', 8453]);
  assert.deepEqual(payIn(10000000n), { to: USDC, data: '0xa9059cbb' + RESERVE.slice(2).toLowerCase().padStart(64, '0') + w(10000000n) });
  assert.deepEqual(giveBack(12500000n, ME), { to: DOLLAR, data: '0x4a219d8a' + w(12500000n) + w(0xa1n) + w(8453n) });
});
test('amounts', () => {
  assert.deepEqual(['10', '0.5', '1,000.25', '1000000', '', '1,5', '1.1234567', '-1', '1e3', ' 7 ', '1,00'].map(toUnits), [10000000n, 500000n, 1000250000n, 1000000000000n, null, null, null, null, null, 7000000n, null]);
  assert.deepEqual([money(1000250000n), plainMoney('1000250000'), money(0), money(10n), money(25000000n)], ['1,000.25', '1000.25', '0', '0.00001', '25']);
  for (const n of [1n, 10n, 999999n, 1234567890123n]) assert.equal(toUnits(money(n)), n);
});
test('what is refused, and that giving back stays open', () => {
  const s = { closed: false, contract: false, paused: false, usdc: '50000000', oysd: '40000000', room: '45000000', eth: '1', oys: '1' }, u = (n) => BigInt(n) * 1000000n;
  assert.deepEqual([problem('in', u(45), s), problem('out', u(40), s), problem('in', null, s)], ['', '', '']);
  assert.match(problem('in', 9999999n, s), /smallest/); assert.match(problem('in', u(51), s), /You have 50 USDC on Base/); assert.match(problem('in', u(46), s), /At most 45/); assert.match(problem('out', u(41), s), /You have 40 OYSD/);
  assert.match(problem('in', u(10), { ...s, eth: '0' }), /ETH on Base/); assert.match(problem('out', u(10), { ...s, oys: '0' }), /little OYS/);
  for (const k of ['closed', 'contract', 'paused']) { assert.notEqual(problem('in', u(10), { ...s, [k]: true }), ''); assert.equal(problem('out', u(10), { ...s, [k]: true }), ''); }
});
test('the server serves every page of the app host that the browser knows', async () => {
  const fs = await import('node:fs'), read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  const server = new RegExp(/^const APP_PAGE = \/(.+)\/;$/m.exec(read('server.js'))[1]);
  const names = [.../APP_PAGES = new Set\(\[([^\]]+)/.exec(read('web/src/lib/net.js'))[1].matchAll(/'([a-z-]+)'/g)].map((m) => m[1]);
  assert.ok(names.includes('dollar') && names.length > 15);
  assert.deepEqual(names.filter((n) => !server.test('/' + n.replace('private-pool', 'private/pool'))), []);
});
