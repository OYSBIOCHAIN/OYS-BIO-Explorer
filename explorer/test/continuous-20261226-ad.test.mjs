// Continuous audit of 26 December 2026, lane AD (money paths), as tests.
//   node --test explorer/test/continuous-20261226-ad.test.mjs
// AD-1: the Studio "Release unlocked" button read only releasable(): a lock made with the first lock template (1.0.0, before
//       SC2) whose owner was given up pays a release to the zero address, so the coin is burned. release() now reads
//       owner() first and sends nothing when it is the zero address.
// AD-2: amounts with more digits after the dot than the token has were rounded by parseUnits (half up), so a token lock
//       sent more than typed and a supply differed from what was typed; decimals were not checked (19, 1.5, empty), and
//       the capped supply was compared as floats. A token lock of more than the wallet holds left an empty lock.
// AD-3: a linear lock could end in the past, which makes a "lock" that is unlocked in full the moment it is made.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseUnits, isAddress } from 'viem';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const vue = fs.readFileSync(path.join(HERE, '../web/src/pages/Create.vue'), 'utf8');

function slice(startText, endText) {
  const start = vue.indexOf(startText);
  const end = vue.indexOf(endText, start);
  assert.ok(start > 0 && end > start, `Create.vue has ${startText}`);
  return vue.slice(start, end + endText.length);
}
const helpers = [
  slice('const num = (v) => {', '\n};\n'),
  slice('const tooFine = ', ';\n'),
  slice('const unitsOf = ', ';\n'),
  slice('const digitsText = ', ';\n'),
  slice('const utcSeconds = ', ';\n'),
].join('\n');
const problemsSrc = slice('const problems = computed(() => {', '\n  return p;\n});\n');

// the page's own problems() run on plain objects
function problemsFor(state) {
  const names = ['computed', 'parseUnits', 'isAddress', 'kind', 'tk', 'mm', 'nf', 'mt', 'lk', 'acct', 'reservedName', 'reservedSymbol', 'isTestnet', 'KNOWN', 'KNOWN_NAMES', 'chainName', 'baseOk', 'isLink', 'setStats', 'folderLeft', 'lockSymbol'];
  const f = new Function(...names, `${helpers}\n${problemsSrc}\nreturn problems.value;`);
  const computed = (fn) => ({ get value() { return fn(); } });
  const base = {
    kind: { value: 'token' },
    tk: { name: 'Good', symbol: 'GOOD', supply: '1000000', mode: 'fixed', max: '', decimals: 18, image: '', desc: '' },
    mm: { name: 'Meme', symbol: 'MEME', supply: '1000000000', renounce: true, image: '', desc: '' },
    nf: {}, mt: {},
    lk: { asset: 'coin', token: '', tokenInfo: null, amount: '10', beneficiary: '', mode: 'date', unlock: day(365), start: day(0), end: day(730), cliff: '' },
    acct: { value: null },
  };
  const s = { ...base, ...state, tk: { ...base.tk, ...state.tk }, mm: { ...base.mm, ...state.mm }, lk: { ...base.lk, ...state.lk } };
  return f(computed, parseUnits, isAddress, s.kind, s.tk, s.mm, s.nf, s.mt, s.lk, s.acct, () => false, () => false, () => true, /^$/, /^$/, () => 'OysBio Chain',
    () => true, () => true, { value: {} }, { value: null }, { value: s.lk.asset === 'coin' ? 'OYS' : s.lk.tokenInfo ? s.lk.tokenInfo.symbol : 'tokens' });
}
function day(n) {
  return new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
}

test('AD-1: release reads owner() first and sends nothing for a lock without an owner', () => {
  const fn = slice('async function release(c) {', '\n}\n');
  const guard = fn.indexOf("call(c.address, abi, 'owner', [])");
  assert.ok(guard > 0, 'release() reads owner()');
  assert.match(fn, /\/\^0x0\{40\}\$\/i\.test\(String\(await call\(c\.address, abi, 'owner', \[\]\)\)\)\) return toast\(/);
  assert.ok(guard < fn.indexOf("functionName: 'release'"), 'the owner check comes before any release is sent');
  assert.ok(guard < fn.indexOf("'releasable'"), 'and before anything else is read');
});

test('AD-2: an amount with more digits after the dot than the token has is refused, never rounded', () => {
  // the rounding the page used to send: 1.5 of a 0-decimal token became 2
  assert.equal(parseUnits('1.5', 0), 2n);
  const lock0 = problemsFor({ kind: { value: 'lock' }, lk: { asset: 'token', tokenInfo: { symbol: 'ZD', decimals: 0, balance: 100n }, amount: '1.5' } });
  assert.ok(lock0.some((m) => /ZD has 0 decimals: the amount has no digits after the dot/.test(m)), lock0.join(' | '));
  assert.deepEqual(problemsFor({ kind: { value: 'lock' }, lk: { asset: 'token', tokenInfo: { symbol: 'ZD', decimals: 0, balance: 100n }, amount: '2' } }), []);
  const lock6 = problemsFor({ kind: { value: 'lock' }, lk: { asset: 'token', tokenInfo: { symbol: 'USD6', decimals: 6, balance: 10n ** 12n }, amount: '1.1234567' } });
  assert.ok(lock6.some((m) => /at most 6 digits after the dot/.test(m)));
  assert.deepEqual(problemsFor({ kind: { value: 'lock' }, lk: { asset: 'token', tokenInfo: { symbol: 'USD6', decimals: 6, balance: 10n ** 12n }, amount: '1.123456' } }), []);
  const coin = problemsFor({ kind: { value: 'lock' }, lk: { amount: '1.0000000000000000001' } });
  assert.ok(coin.some((m) => /OYS has 18 decimals/.test(m)));
  const token0 = problemsFor({ tk: { decimals: 0, supply: '1000.5' } });
  assert.ok(token0.some((m) => /With 0 decimals the starting supply has no digits after the dot/.test(m)));
  const meme = problemsFor({ kind: { value: 'meme' }, mm: { supply: '1.0000000000000000001' } });
  assert.ok(meme.some((m) => /The supply has at most 18 digits after the dot/.test(m)));
});

test('AD-2: decimals are a whole number from 0 to 18', () => {
  for (const d of [19, -1, 1.5, '', NaN]) assert.ok(problemsFor({ tk: { decimals: d } }).includes('Decimals are a whole number from 0 to 18.'), String(d));
  for (const d of [0, 6, 18]) assert.deepEqual(problemsFor({ tk: { decimals: d, supply: '1000' } }), [], String(d));
});

test('AD-2: the capped supply is compared exactly, not as floats', () => {
  // as floats these two are equal, so the old check let a deploy through that the contract refuses
  const supply = '9007199254740993';
  const max = '9007199254740992';
  assert.equal(Number(max) < Number(supply), false);
  const p = problemsFor({ tk: { mode: 'capped', supply, max, decimals: 0 } });
  assert.ok(p.includes('The maximum supply must be at least the starting supply.'), p.join(' | '));
  assert.deepEqual(problemsFor({ tk: { mode: 'capped', supply: max, max: supply, decimals: 0 } }), []);
  assert.deepEqual(problemsFor({ tk: { mode: 'capped', supply: '1000000', max: '1000000', decimals: 18 } }), []);
});

test('AD-2: a token lock of more than the wallet holds is refused before the lock is made', () => {
  const p = problemsFor({ kind: { value: 'lock' }, lk: { asset: 'token', tokenInfo: { symbol: 'TK', decimals: 18, balance: parseUnits('5', 18) }, amount: '5.000000000000000001' } });
  assert.ok(p.includes('You hold less TK than this amount.'), p.join(' | '));
  assert.deepEqual(problemsFor({ kind: { value: 'lock' }, lk: { asset: 'token', tokenInfo: { symbol: 'TK', decimals: 18, balance: parseUnits('5', 18) }, amount: '5' } }), []);
  // a balance that could not be read does not block the page
  assert.deepEqual(problemsFor({ kind: { value: 'lock' }, lk: { asset: 'token', tokenInfo: { symbol: 'TK', decimals: 18, balance: null }, amount: '5' } }), []);
});

test('AD-3: a linear lock must end in the future', () => {
  const past = problemsFor({ kind: { value: 'lock' }, lk: { mode: 'linear', start: day(-400), end: day(-10) } });
  assert.ok(past.some((m) => /The end must be in the future/.test(m)), past.join(' | '));
  // a start in the past is allowed (a part is unlocked at once, as the drawing shows), the end is not
  assert.deepEqual(problemsFor({ kind: { value: 'lock' }, lk: { mode: 'linear', start: day(-30), end: day(300) } }), []);
  assert.deepEqual(problemsFor({ kind: { value: 'lock' }, lk: { mode: 'linear', start: day(0), end: day(730) } }), []);
});
