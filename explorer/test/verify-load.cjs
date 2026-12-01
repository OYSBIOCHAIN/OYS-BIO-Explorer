'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const ROOT = arg('root', '/opt/oysbio');
const { privateKeyToAccount, generatePrivateKey } = require(path.join(ROOT, 'explorer', 'node_modules', 'viem', 'accounts'));
const { createSiweMessage } = require(path.join(ROOT, 'explorer', 'node_modules', 'viem', 'siwe'));

const PORT = Number(arg('port', 4100));
const HOST = arg('host', 'explorer-testnet.oys.bio');
const ORIGIN = `https://${HOST}`;
const CHAIN = Number(arg('chain', 69798));
const TARGET = String(arg('target', '')).toLowerCase();
const INPUT = fs.readFileSync(arg('input'), 'utf8');
const COMPILER = arg('compiler', 'v0.8.38+commit.1835d247');
const BURST = Number(arg('burst', 30));
const WORKERS = Number(arg('workers', 6));
const SUSTAIN_S = Number(arg('seconds', 120));
const UNIT = arg('unit', 'oysbio-explorer');
const OUT = arg('out', '');
if (!/^0x[0-9a-f]{40}$/.test(TARGET)) throw new Error('--target <contract address> is required');

let ipN = 0;
const nextIp = () => {
  ipN++;
  return `198.18.${Math.floor(ipN / 250)}.${(ipN % 250) + 1}`;
};
function call(method, p, { body, cookie, ip } = {}) {
  return new Promise((resolve) => {
    const t0 = process.hrtime.bigint();
    const data = body == null ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const headers = { host: HOST, 'x-forwarded-for': ip || '198.19.0.1', 'x-forwarded-proto': 'https', 'user-agent': 'oysbio-loadtest/1.0' };
    if (data) Object.assign(headers, { 'content-type': 'application/json', 'content-length': data.length, origin: ORIGIN });
    if (cookie) headers.cookie = cookie;
    const req = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers, timeout: 600000 }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const ms = Number(process.hrtime.bigint() - t0) / 1e6;
        let json = null;
        try {
          json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {}
        resolve({ status: res.statusCode, ms, json, setCookie: res.headers['set-cookie'] || [] });
      });
    });
    req.on('error', (e) => resolve({ status: 0, ms: Number(process.hrtime.bigint() - t0) / 1e6, error: e.message }));
    req.on('timeout', () => req.destroy(new Error('timeout')));
    if (data) req.write(data);
    req.end();
  });
}
const users = [];
async function newUser() {
  const ip = nextIp();
  const account = privateKeyToAccount(generatePrivateKey());
  const n = await call('GET', '/api/auth/nonce', { ip });
  if (n.status !== 200) throw new Error(`nonce ${n.status} ${JSON.stringify(n.json)}`);
  const message = createSiweMessage({ domain: HOST, address: account.address, statement: 'Sign in to the OysBio explorer.', uri: ORIGIN, version: '1', chainId: CHAIN, nonce: n.json.nonce, issuedAt: new Date() });
  const signature = await account.signMessage({ message });
  const l = await call('POST', '/api/auth/login', { ip, body: { message, signature } });
  const c = l.setCookie.map((x) => x.split(';')[0]).find((x) => /^oys_session/.test(x));
  if (l.status !== 200 || !c) throw new Error(`login ${l.status} ${JSON.stringify(l.json)}`);
  const u = { ip, cookie: c };
  users.push(u);
  return u;
}
const verify = (u) => call('POST', '/api/verify', { ip: u.ip, cookie: u.cookie, body: { address: TARGET, compilerVersion: COMPILER, mode: 'standard-json', standardJson: INPUT } });
const pct = (arr, p) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]);
};
const unitProp = (prop) => {
  try {
    return execFileSync('systemctl', ['show', UNIT, '-p', prop, '--value'], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
};
const load1 = () => Number(fs.readFileSync('/proc/loadavg', 'utf8').split(' ')[0]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const report = { at: new Date().toISOString(), host: HOST, target: TARGET, burst: BURST, workers: WORKERS, seconds: SUSTAIN_S };
  const restartsBefore = unitProp('NRestarts');
  const statsLat = { baseline: [], load: [] };
  let phase = 'baseline';
  let sampling = true;
  const peak = { memory: 0, load: 0, queue: 0 };
  const sampler = (async () => {
    const sip = '198.19.1.1';
    while (sampling) {
      const r = await call('GET', '/api/stats', { ip: sip });
      if (r.status === 200) statsLat[phase === 'baseline' ? 'baseline' : 'load'].push(r.ms);
      peak.memory = Math.max(peak.memory, Number(unitProp('MemoryCurrent')) || 0);
      peak.load = Math.max(peak.load, load1());
      await sleep(500);
    }
  })();
  const queueSampler = (async () => {
    while (sampling) {
      await new Promise((resolve) => {
        http.get({ host: '127.0.0.1', port: 9670, path: '/metrics' }, (res) => {
          let s = '';
          res.on('data', (d) => (s += d)).on('end', () => {
            const m = s.match(/^oysbio_explorer_verify_queue\s+(\d+)/m);
            if (m) peak.queue = Math.max(peak.queue, Number(m[1]));
            resolve();
          });
        }).on('error', resolve);
      });
      await sleep(250);
    }
  })();
  await sleep(10000);

  phase = 'single';
  const u0 = await newUser();
  const single = await verify(u0);
  report.single = { status: single.status, ms: Math.round(single.ms), error: single.json && single.json.error ? String(single.json.error).slice(0, 120) : null };

  phase = 'burst';
  const burstUsers = [];
  for (let i = 0; i < BURST; i++) burstUsers.push(await newUser());
  const t0 = Date.now();
  const burst = await Promise.all(burstUsers.map((u) => verify(u)));
  const byStatus = (rs) => rs.reduce((m, r) => ((m[r.status] = (m[r.status] || 0) + 1), m), {});
  report.burst = {
    statuses: byStatus(burst), drainedSeconds: Math.round((Date.now() - t0) / 100) / 10,
    busyAnswerMsP95: pct(burst.filter((r) => r.status === 503).map((r) => r.ms), 95),
    compiledMsP95: pct(burst.filter((r) => r.status === 400).map((r) => r.ms), 95),
  };

  phase = 'sustained';
  const done = [];
  const end = Date.now() + SUSTAIN_S * 1000;
  await Promise.all(Array.from({ length: WORKERS }, async () => {
    while (Date.now() < end) {
      const u = await newUser();
      done.push(await verify(u));
    }
  }));
  report.sustained = {
    requests: done.length, statuses: byStatus(done), perMinute: Math.round((done.length / SUSTAIN_S) * 60 * 10) / 10,
    latencyMs: { p50: pct(done.map((r) => r.ms), 50), p95: pct(done.map((r) => r.ms), 95), max: pct(done.map((r) => r.ms), 100) },
  };

  sampling = false;
  await sampler;
  await queueSampler;
  let loggedOut = 0;
  for (const u of users) if ((await call('POST', '/api/auth/logout', { ip: u.ip, cookie: u.cookie, body: {} })).status === 200) loggedOut++;
  report.sessions = { created: users.length, loggedOut };
  report.apiStatsMs = {
    baseline: { n: statsLat.baseline.length, p50: pct(statsLat.baseline, 50), p95: pct(statsLat.baseline, 95) },
    underLoad: { n: statsLat.load.length, p50: pct(statsLat.load, 50), p95: pct(statsLat.load, 95), max: pct(statsLat.load, 100) },
  };
  report.peak = { explorerMemoryMB: Math.round(peak.memory / 1048576), memoryLimitMB: Math.round(Number(unitProp('MemoryMax')) / 1048576) || null, load1: peak.load, verifyQueue: peak.queue };
  report.restarts = { before: restartsBefore, after: unitProp('NRestarts') };
  report.ok = report.restarts.before === report.restarts.after && !done.some((r) => r.status === 0 || r.status >= 500 && r.status !== 503) && burst.every((r) => r.status === 400 || r.status === 503);
  const text = JSON.stringify(report, null, 2);
  if (OUT) fs.writeFileSync(OUT, text + '\n');
  console.log(text);
})().catch((e) => {
  console.error(`FAILED: ${e.stack || e.message}`);
  process.exit(1);
});
