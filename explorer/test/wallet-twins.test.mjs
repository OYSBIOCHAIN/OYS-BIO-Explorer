import test from 'node:test';
import assert from 'node:assert/strict';
import { oneCopy, walletTwins, TWINS } from '../web/src/lib/wallet-twins.js';

// a window with n copies of the wallet behind it, each answering every question of the page
function page(n) {
  const on = new Set(), asked = [];
  const win = { oysbio: n ? { isOysBio: true } : undefined, location: { origin: 'https://explorer.oys.bio' }, addEventListener: (_, f) => on.add(f), removeEventListener: (_, f) => on.delete(f) };
  const say = (data) => setTimeout(() => { for (const f of [...on]) f({ source: win, data }); }, 5);
  win.postMessage = (m) => { asked.push(m.method); for (let i = 0; i < n; i++) say({ target: 'oysbio-wallet:page', kind: 'result', id: m.id, result: '0x110a5' }); say({ target: 'oysbio-wallet:page', kind: 'result', id: 'another', result: 1 }); };
  return { win, on, asked };
}

test('two copies of the wallet are seen, one or none is not, and nothing stays listening', async () => {
  for (const [n, want] of [[0, false], [1, false], [2, true], [3, true]]) {
    const p = page(n);
    assert.equal(await walletTwins(p.win, 60), want, `${n} copies`);
    assert.equal(p.on.size, 0);
    assert.ok(p.asked.every((m) => m === 'eth_chainId'), 'only a question that opens no window');
  }
});

test('with two copies the wallet is not asked; another wallet is never held up', async () => {
  await assert.rejects(oneCopy({ isOysBio: true }, page(2).win), (e) => e.code === 'TWINS' && e.message === TWINS);
  const other = page(2);
  await oneCopy({ isMetaMask: true }, other.win);
  assert.equal(other.asked.length, 0);
  await oneCopy({ isOysBio: true }, page(1).win);
});
