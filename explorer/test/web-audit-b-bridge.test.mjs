// A bridge transfer that swaps on the way never goes through a pool of tokens the OysBio list does not name: anybody can make such a pool and set its price. The same rule as on the Swap page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { NATIVE, planRoutes } from '../web/src/lib/route-core.js';
import { routePairs } from '../web/src/lib/dex-guard.js';

const at = (n) => '0x' + n.repeat(20);
const [WOYS, SEP, USD, EVIL] = [at('11'), at('22'), at('33'), at('66')];
const E = 10n ** 18n;
const listed = { [SEP]: { address: SEP, symbol: 'sepETH', trusted: true, listed: true, official: true }, [USD]: { address: USD, symbol: 'tUSDC', trusted: true, listed: true, official: true } };
const tokenOf = (a) => listed[String(a).toLowerCase()] || null;
const pool = (address, token0, token1, r0, r1) => ({ address, token0, token1, reserve0: String(r0 * E), reserve1: String(r1 * E) });
const honest = [pool(at('a1'), SEP, WOYS, 100n, 1000n), pool(at('a2'), WOYS, USD, 1000n, 1000n)];
const bait = [pool(at('b1'), SEP, EVIL, 100n, 100000n), pool(at('b2'), EVIL, USD, 1000n, 100000n)];
const plan = (pairs) => planRoutes({ dir: 'in', from: NATIVE, to: USD, amount: E, route: { local: SEP, fee: { in: '0', out: '0' }, swapBridge: null }, pairs, woys: WOYS });
const hops = (r) => r.plans.map((p) => p.legs[1].path.map((x) => x.toLowerCase()));

test('a better price through an unlisted token is not taken', () => {
  const all = [...honest, ...bait];
  assert.ok(hops(plan(all)).some((p) => p.includes(EVIL)), 'the planner alone would take it');
  const kept = hops(plan(routePairs(all, SEP, USD, tokenOf, WOYS)));
  assert.ok(kept.length > 0);
  for (const p of kept) assert.ok(!p.includes(EVIL), p.join(' > '));
  assert.equal(plan(routePairs(bait, SEP, USD, tokenOf, WOYS)).plans.length, 0, 'no route is better than that one');
});

test('the Bridge page gives the planner only those pools, at the quote and at the second step', () => {
  const s = fs.readFileSync(new URL('../web/src/pages/Bridge.vue', import.meta.url), 'utf8');
  assert.equal(s.match(/pairs: (?:dexOn\.value \? )?poolsFor\(/g).length, 2);
  assert.doesNotMatch(s, /pairs: (?:dexOn\.value \? )?dex\.info\.pairs/);
});
