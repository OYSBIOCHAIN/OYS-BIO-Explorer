// The server and the browser each have a list of the pages of the app host.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
test('the server serves every page of the app host that the browser knows', () => {
  const server = new RegExp(/^const APP_PAGE = \/(.+)\/;$/m.exec(read('server.js'))[1]);
  const names = [.../APP_PAGES = new Set\(\[([^\]]+)/.exec(read('web/src/lib/net.js'))[1].matchAll(/'([a-z-]+)'/g)].map((m) => m[1]);
  assert.ok(names.length > 15);
  assert.deepEqual(names.filter((n) => !server.test('/' + n.replace('private-pool', 'private/pool').replace('airdrop-join', 'airdrop/join'))), []);
});
