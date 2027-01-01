// Stake & earn, validator staking and mining.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('the stake is read from the text that was typed, never from a number field', () => {
  for (const f of ['Earn.vue', 'Staking.vue']) {
    const s = read(`web/src/pages/${f}`);
    assert.doesNotMatch(s, /type="number"|parseEther/, f);
    assert.match(s, /typedUnits\((?:form\.value\.)?amount(?:\.value)?\) != null/, f);
    assert.match(s, /await sendTransaction\(\{.*expect: me/, f);
  }
});

// the held solutions of lib/mining-session.js, run as they stand there
function miner(running) {
  const s = read('web/src/lib/mining-session.js');
  const cut = (from, to) => { const i = s.indexOf(from); assert.ok(i >= 0, from); return s.slice(i, s.indexOf(to, i)); };
  const code = cut('const held = [];', 'function submit(s)') + cut("      if (ms.running) retarget();\n", '    } catch').replace(/^/, 'function look(i) {\n') + '\n}\nreturn { held, look, full: (e) => { fullEpoch = e; } };';
  const sent = [];
  return { sent, ...new Function('ms', 'retarget', 'send', code)({ running }, () => { sent.push('retarget'); }, (x) => sent.push(x.nonce)) };
}
test('solutions kept for the next round are sent then, also after the miner was stopped', () => {
  const m = miner(false);
  const entry = { status: 'held' }, late = { status: 'held' };
  m.held.push({ s: { epoch: 4, nonce: 'n4' }, entry }, { s: { epoch: 3, nonce: 'n3' }, entry: late });
  m.full(4);
  m.look({ work: { epoch: 4 } });
  assert.deepEqual(m.sent, [], 'the round is still full');
  m.look({ work: null });
  assert.deepEqual(m.sent, []);
  m.look({ work: { epoch: 5 } });
  assert.deepEqual(m.sent, ['n4']);
  assert.equal(late.status, 'refused', 'one of an earlier round is no longer shown as waiting');
  assert.equal(m.held.length, 0);
  m.look({ work: { epoch: 5 } });
  assert.deepEqual(m.sent, ['n4'], 'once');
});
test('a running miner goes on as before', () => {
  const m = miner(true);
  m.look({ work: { epoch: 5 } });
  assert.deepEqual(m.sent, ['retarget']);
});

test('a solution sent before mining has started is answered with a reason, not with a server error', () => {
  const s = read('lib/mining.js');
  const submit = s.slice(s.indexOf('async function apiSubmit('));
  assert.ok(submit.indexOf("if (!info.work) throw httpError(409, 'Mining has not started yet.');") > 0);
  assert.ok(submit.indexOf('if (!info.work)') < submit.indexOf('info.work.epoch'));
});

test('the part for GHAI is on both pages: from the Network Launch while the contract does not make it, else as the API gives it', () => {
  const mining = read('web/src/pages/Mining.vue'), staking = read('web/src/pages/Staking.vue');
  const plan = /<template v-if="!ghai"> From the Network Launch, 25% of every reward goes to <a [^>]*>GHAI<\/a>, [^<]*and 75% to you[^<]*<\/template>/;
  assert.match(mining, new RegExp('<p v-if="!isTestnet\\(\\)" data-test="ghai-plan">' + plan.source));
  assert.match(staking, new RegExp('<div class="notice" data-test="ghai-note"><b>Your reward\\.</b>' + plan.source + '<template v-else>'), 'on both networks');
  for (const s of [mining, staking]) assert.match(s, /<li v-if="ghai">\{\{ ghai\.shareBps \/ 100 \}\}% of every reward goes to/);
});
