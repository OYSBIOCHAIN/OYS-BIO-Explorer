// OYS-332: the pool's time-weighted average price, from Uniswap V2 price accumulators (explorer/lib/twap.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { cumulativeAt, averagePrice, createTwapBook, Q112 } = require('../lib/twap.js');
const near = (a, b, rel = 1e-9) => assert.ok(Math.abs(a - b) <= Math.abs(b) * rel, `${a} != ${b}`);
// a pool of WOYS (token0, 18 decimals) and USDC (token1, 6 decimals) at 0.30 USDC per OYS
const pool = (oys, usdc) => ({ r0: BigInt(Math.round(oys * 1e6)) * 10n ** 12n, r1: BigInt(Math.round(usdc * 1e6)) });
const O = { baseIs0: true, dec0: 18, dec1: 6 };

test('a constant price averages to itself, with the decimals of both tokens applied', () => {
  const p = pool(1_000_000, 300_000);
  const a = cumulativeAt({ cum0: 0n, cum1: 0n, ...p, tsLast: 1000 }, 1000);
  const b = cumulativeAt({ cum0: 0n, cum1: 0n, ...p, tsLast: 1000 }, 2800);
  near(averagePrice(a, b, O), 0.3);
  near(averagePrice(a, b, { baseIs0: false, dec0: 18, dec1: 6 }), 1 / 0.3, 1e-6);
});

test('a price held for part of the window counts only for that part (one trade cannot set the price)', () => {
  const t0 = 10_000;
  const start = cumulativeAt({ cum0: 0n, cum1: 0n, ...pool(1_000_000, 300_000), tsLast: t0 }, t0);
  // 1,790 s at 0.30, then someone pushes the pool to 3.00 for the last 10 s
  const mid = cumulativeAt({ cum0: start.cum0, cum1: start.cum1, ...pool(1_000_000, 300_000), tsLast: t0 }, t0 + 1790);
  const end = cumulativeAt({ cum0: mid.cum0, cum1: mid.cum1, ...pool(100_000, 300_000), tsLast: t0 + 1790 }, t0 + 1800);
  const avg = averagePrice(start, end, O);
  near(avg, (0.3 * 1790 + 3 * 10) / 1800, 1e-6);
  assert.ok(avg < 0.32, 'a tenfold spike for 10 s moves a 30-minute average by under 7%');
});

test('the accumulators wrap at 2^256 and the timestamp at 2^32 as in the pool contract', () => {
  const p = pool(1_000_000, 300_000);
  const big = (1n << 256n) - 5n;
  const a = { t: 4_294_967_000, cum0: big, cum1: 0n };
  const b = cumulativeAt({ cum0: big, cum1: 0n, ...p, tsLast: 4_294_967_000 % 2 ** 32 }, 4_294_967_000 + 1800);
  assert.ok(b.cum0 < big, 'wrapped');
  near(averagePrice(a, b, O), 0.3);
  // blockTimestampLast stored as a wrapped uint32 still gives the right elapsed time
  const c = cumulativeAt({ cum0: 0n, cum1: 0n, ...p, tsLast: (2 ** 32 + 100) % 2 ** 32 }, 2 ** 32 + 1900);
  near(Number(c.cum0 / 1800n) / Number(Q112) * 1e12, 0.3, 1e-6);
});

test('the book publishes nothing until a reading is a full window old, keeps one reading a minute, and drops old ones', () => {
  const book = createTwapBook({ windowSec: 1800, keepSec: 3600 });
  const p = pool(1_000_000, 300_000);
  let cur = { t: 0, cum0: 0n, cum1: 0n };
  const at = (t) => (cur = cumulativeAt({ cum0: cur.cum0, cum1: cur.cum1, ...p, tsLast: cur.t }, t));
  for (let t = 60; t < 1800; t += 60) {
    const r = at(t);
    book.add('pool', r);
    assert.equal(book.price('pool', r, O), null, `no full window at ${t}s`);
  }
  const r = at(1860);
  assert.equal(book.add('pool', r), true);
  near(book.price('pool', r, O), 0.3);
  assert.equal(book.add('pool', { ...r, t: r.t + 10 }), false, 'at most one reading a minute');
  for (let t = 1920; t <= 6000; t += 60) book.add('pool', at(t));
  const list = book.readings('pool');
  assert.ok(list[list.length - 1].t - list[0].t <= 3600, 'readings older than keepSec are dropped');
  assert.equal(book.price('other', r, O), null);
});
