import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from '../web/src/lib/once.js';

test('a second click while the first works does nothing; afterwards it works again, also after an error', async () => {
  let runs = 0;
  let open;
  const go = once(async (fail) => { runs++; await new Promise((r) => { open = r; }); if (fail) throw new Error('no'); return runs; });
  const a = go();
  assert.equal(await go(), undefined);
  assert.equal(runs, 1);
  open();
  assert.equal(await a, 1);
  const b = go(true);
  open();
  await assert.rejects(b, /no/);
  const c = go();
  open();
  assert.equal(await c, 3);
});
