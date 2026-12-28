// The small helpers of the pages: timers that rest out of sight, amounts read digit by digit, arrow
// keys in tab lists, and what an answer of the relayer says about a payment.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { everySeen, clearSeen } from '../web/src/lib/seen.js';
import { typedNumber, typedUnits } from '../web/src/lib/amount.js';
import { onArrow, placeAfter } from '../web/src/lib/arrow-keys.js';
import { relayReceipt, relayUnknown } from '../web/src/lib/relay-outcome.js';

test('a timer asks nothing while the page is out of sight and once when it is seen again', () => {
  mock.timers.enable({ apis: ['setInterval'] });
  const on = new Set();
  globalThis.document = { hidden: false, addEventListener: (_, f) => on.add(f), removeEventListener: (_, f) => on.delete(f) };
  try {
    let n = 0, always = false;
    const see = (yes) => { document.hidden = !yes; for (const f of on) f(); };
    const id = everySeen(() => { n++; }, 1000, () => always);
    mock.timers.tick(2000);
    assert.equal(n, 2);
    see(false);
    mock.timers.tick(5000);
    assert.equal(n, 2, 'out of sight');
    see(true);
    assert.equal(n, 3, 'one reading at once');
    see(false); see(true);
    assert.equal(n, 3, 'nothing was missed in between');
    always = true;
    see(false);
    mock.timers.tick(1000);
    assert.equal(n, 4, 'a miner keeps reading');
    clearSeen(id);
    always = false;
    see(true);
    mock.timers.tick(5000);
    assert.equal(n, 4);
    assert.equal(on.size, 0, 'no listener stays behind');
    clearSeen(undefined);
  } finally {
    mock.timers.reset();
    delete globalThis.document;
  }
});

test('an amount is read as it was typed, to the last digit; anything else is refused', () => {
  assert.equal(typedUnits('1'), 10n ** 18n);
  assert.equal(typedUnits('0.0000001'), 10n ** 11n); // a number field gave 1e-7 here, which cannot be read
  assert.equal(typedUnits('123456789.123456789012345678'), 123456789123456789012345678n);
  assert.equal(typedUnits('0.1234567890123456789'), 123456789012345678n, 'cut, never rounded up');
  assert.equal(typedUnits(' .5 '), 5n * 10n ** 17n);
  assert.equal(typedUnits('5.'), 5n * 10n ** 18n);
  assert.equal(typedUnits('1.5', 6), 1500000n);
  assert.equal(typedUnits('1.5', 0), 1n);
  for (const bad of ['', ' ', '.', '1e3', '1e-7', '0x10', '-1', '+1', '1,5', '1 000', '1.2.3', 'abc', null, undefined, NaN, Infinity]) assert.equal(typedUnits(bad), null, String(bad));
  assert.equal(typedNumber('2500.25'), 2500.25);
  assert.equal(typedNumber('1e3'), 0);
});

test('arrow keys: the place they lead to, around the ends, and never for a key that is not theirs', () => {
  assert.equal(placeAfter('tablist', 'ArrowRight', 2, 3), 0);
  assert.equal(placeAfter('tablist', 'ArrowLeft', 0, 3), 2);
  assert.equal(placeAfter('tablist', 'ArrowDown', 0, 3), -1, 'up and down scroll the page');
  assert.equal(placeAfter('radiogroup', 'ArrowDown', 0, 3), 1);
  assert.equal(placeAfter('menu', 'ArrowRight', 0, 3), -1);
  assert.equal(placeAfter('menu', 'End', 0, 3), 2);
  assert.equal(placeAfter('menu', 'Home', 2, 3), 0);
  assert.equal(placeAfter('tablist', 'Enter', 0, 3), -1);
  assert.equal(placeAfter('tablist', 'ArrowRight', -1, 3), -1);
  assert.equal(placeAfter('tablist', 'ArrowRight', 0, 1), -1);
  assert.equal(placeAfter('listbox', 'Home', 0, 3), -1);
});

test('arrow keys: a tab is taken, a menu entry is only reached, a disabled one is passed over', () => {
  const press = (kind, key, disabled = [], extra = {}) => {
    const did = [];
    const items = ['a', 'b', 'c'].map((n) => ({ n, disabled: disabled.includes(n), getAttribute: () => null, focus: () => did.push(`focus ${n}`), click: () => did.push(`click ${n}`) }));
    const box = { getAttribute: () => kind, querySelectorAll: () => items };
    items[0].closest = (sel) => (sel.includes('tablist"], ') ? box : items[0]);
    onArrow({ key, target: items[0], preventDefault: () => did.push('taken'), ...extra });
    return did;
  };
  assert.deepEqual(press('tablist', 'ArrowRight'), ['taken', 'focus b', 'click b']);
  assert.deepEqual(press('tablist', 'ArrowRight', ['b']), ['taken', 'focus c', 'click c']);
  assert.deepEqual(press('menu', 'ArrowDown'), ['taken', 'focus b']);
  assert.deepEqual(press('tablist', 'ArrowRight', [], { defaultPrevented: true }), []);
  assert.deepEqual(press('tablist', 'ArrowRight', [], { altKey: true }), [], 'back and forward of the browser');
});

test('only a refusal of the relayer itself means that nothing moved', () => {
  const e = (status) => Object.assign(new Error('x'), { status });
  for (const s of [400, 403, 409, 429, 503]) assert.equal(relayUnknown(e(s)), false, String(s));
  for (const s of [500, 502, 504, 520, 522, 524]) assert.equal(relayUnknown(e(s)), true, String(s));
  assert.equal(relayUnknown(new TypeError('Failed to fetch')), true);
});

test('a relayed payment that is not in a block yet is looked up, never taken as done', async () => {
  const no = () => { throw new Error('not asked'); };
  assert.deepEqual(await relayReceipt({ txHash: '0x1', block: 7, pending: false }, no), { status: '0x1', blockNumber: 7 });
  const asked = [];
  assert.equal(await relayReceipt({ txHash: '0x2', block: null, pending: true }, async (h) => { asked.push(h); return null; }), null);
  assert.deepEqual(await relayReceipt({ txHash: '0x3', block: null, pending: true }, async (h) => ({ status: '0x0', h })), { status: '0x0', h: '0x3' });
  assert.deepEqual(asked, ['0x2']);
});
