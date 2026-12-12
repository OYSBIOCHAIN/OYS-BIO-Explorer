'use strict';
// Time-weighted average price (TWAP) of a Uniswap V2 pool from its own price accumulators (OYS-332). A pool adds
// price x seconds to price0CumulativeLast / price1CumulativeLast at the first trade of each block, in UQ112x112 fixed
// point, so the average price between two readings is (cumulative difference) / (seconds between them) whatever happened
// in between. One trade, or a pool emptied and refilled, moves this average only by its share of the window: to move
// the published OYS price an attacker has to hold the pool price for the whole window while others can trade against it.
// Readings are kept in memory; after a restart no TWAP is published until one reading is a full window old.

const Q112 = 1n << 112n;
const MOD256 = 1n << 256n;
const MOD32 = 1n << 32n;

// The accumulators as they would stand at time t (seconds): the stored value plus the current reserves' price for the
// time since the pool last updated it (blockTimestampLast, a uint32 that wraps).
function cumulativeAt({ cum0, cum1, r0, r1, tsLast }, t) {
  const R0 = BigInt(r0);
  const R1 = BigInt(r1);
  let c0 = BigInt(cum0);
  let c1 = BigInt(cum1);
  const dt = (BigInt(Math.floor(t)) - BigInt(tsLast)) % MOD32;
  const elapsed = dt < 0n ? dt + MOD32 : dt;
  if (elapsed > 0n && R0 > 0n && R1 > 0n) {
    c0 = (c0 + ((R1 * Q112) / R0) * elapsed) % MOD256;
    c1 = (c1 + ((R0 * Q112) / R1) * elapsed) % MOD256;
  }
  return { t: Math.floor(t), cum0: c0, cum1: c1 };
}

// Average price of the base token in quote units between two readings ({ t, cum0, cum1 }), decimals applied.
function averagePrice(older, newer, { baseIs0, dec0, dec1 }) {
  const dt = newer.t - older.t;
  if (!(dt > 0)) return null;
  let d = (BigInt(baseIs0 ? newer.cum0 : newer.cum1) - BigInt(baseIs0 ? older.cum0 : older.cum1)) % MOD256;
  if (d < 0n) d += MOD256;
  const perSecond = d / BigInt(dt); // UQ112x112
  const whole = Number(perSecond / Q112) + Number(perSecond % Q112) / 2 ** 112;
  const shift = baseIs0 ? dec0 - dec1 : dec1 - dec0;
  const price = whole * 10 ** shift;
  return Number.isFinite(price) && price > 0 ? price : null;
}

// Readings per pool: add() keeps at most one reading a minute and drops those older than keepSec; price() uses the
// newest reading that is at least windowSec old, so the average always covers a full window.
function createTwapBook({ windowSec = 1800, keepSec = 2 * 3600, minGapSec = 50 } = {}) {
  const book = new Map();
  function add(pool, reading) {
    const list = book.get(pool) || [];
    const last = list[list.length - 1];
    if (last && reading.t - last.t < minGapSec) return false;
    if (last && reading.t < last.t) return false;
    list.push(reading);
    while (list.length && reading.t - list[0].t > keepSec) list.shift();
    book.set(pool, list);
    return true;
  }
  function price(pool, now, orientation) {
    const list = book.get(pool) || [];
    let older = null;
    for (const r of list) if (now.t - r.t >= windowSec) older = r;
    return older ? averagePrice(older, now, orientation) : null;
  }
  return { add, price, readings: (pool) => (book.get(pool) || []).slice(), windowSec };
}

module.exports = { cumulativeAt, averagePrice, createTwapBook, Q112 };
