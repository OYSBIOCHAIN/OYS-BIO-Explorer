'use strict';
const crypto = require('node:crypto');
const { createPublicClient, http, getAddress, verifyMessage } = require('viem');
const { parseSiweMessage } = require('viem/siwe');

const NONCE_TTL = 10 * 60;
const SESSION_TTL = 7 * 24 * 3600;
const now = () => Math.floor(Date.now() / 1000);
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const authError = (status, message) => Object.assign(new Error(message), { status });
const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i;

function createAuth({ db, rpcUrl, chain, explorerUrl, appUrl = '', cookieName = 'oys_session' }) {
  const COOKIE = cookieName;
  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_nonces (nonce TEXT PRIMARY KEY, created INTEGER);
    CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, address TEXT, created INTEGER, expires INTEGER);
  `);
  const Q = {
    addNonce: db.prepare('INSERT INTO auth_nonces (nonce, created) VALUES (?, ?)'),
    takeNonce: db.prepare('DELETE FROM auth_nonces WHERE nonce = ? AND created >= ?'),
    gcNonces: db.prepare('DELETE FROM auth_nonces WHERE created < ?'),
    addSession: db.prepare('INSERT INTO sessions (token, address, created, expires) VALUES (?, ?, ?, ?)'),
    session: db.prepare('SELECT address, expires FROM sessions WHERE token = ?'),
    dropSession: db.prepare('DELETE FROM sessions WHERE token = ?'),
    gcSessions: db.prepare('DELETE FROM sessions WHERE expires < ?'),
  };
  const client = createPublicClient({
    chain: {
      id: chain.id, name: chain.name,
      nativeCurrency: { name: chain.symbol, symbol: chain.symbol, decimals: 18 },
      rpcUrls: { default: { http: [rpcUrl] } },
    },
    transport: http(rpcUrl, { timeout: 10000 }),
    // sign-in checks never follow an offchain lookup (EIP-3668) to a URL a contract names (tenth audit, I9)
    ccipRead: false,
  });
  const fixed = explorerUrl ? new URL(explorerUrl) : null;
  // The app host (APP_URL, e.g. https://app.oys.bio) is served by this same process: a sign-in there is
  // bound to that host, never to the other one.
  const hosts = [fixed, fixed && appUrl ? new URL(appUrl) : null].filter(Boolean);
  const secure = !!fixed && fixed.protocol === 'https:';
  setInterval(() => {
    Q.gcNonces.run(now() - NONCE_TTL);
    Q.gcSessions.run(now());
  }, 600000).unref();

  function expected(req) {
    if (fixed) {
      const h = String(req.headers.host || '').toLowerCase();
      const u = hosts.find((x) => x.host === h) || fixed;
      return { host: u.host, origin: u.origin };
    }
    const host = String(req.headers.host || '');
    if (!LOOPBACK.test(host)) {
      throw authError(403, 'Wallet sign-in is off on this server: set EXPLORER_URL to the explorer address (https://explorer.<domain>).');
    }
    return { host, origin: `http://${host}` };
  }

  function cookies(req) {
    const out = {};
    for (const part of String(req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=');
      if (i <= 0) continue;
      try {
        out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        continue;
      }
    }
    return out;
  }

  function sessionOf(req) {
    const token = cookies(req)[COOKIE];
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const row = Q.session.get(sha256(token));
    if (!row || row.expires < now()) return null;
    return { address: row.address, token };
  }

  function nonce() {
    const n = crypto.randomBytes(16).toString('hex');
    Q.addNonce.run(n, now());
    return { nonce: n, expiresIn: NONCE_TTL };
  }

  async function login(req, body) {
    const { message, signature } = body || {};
    if (typeof message !== 'string' || message.length > 4000) throw authError(400, 'Missing sign-in message.');
    if (typeof signature !== 'string' || !/^0x[0-9a-fA-F]{130,}$/.test(signature)) throw authError(400, 'Missing or malformed signature.');
    const m = parseSiweMessage(message);
    const exp = expected(req);
    if (!m.address || !m.nonce || !m.domain) throw authError(400, 'This is not a Sign-In with Ethereum message.');
    if (m.domain !== exp.host) throw authError(401, `The message was made for ${m.domain}, not ${exp.host}.`);
    let uriOrigin = null;
    try {
      uriOrigin = m.uri ? new URL(m.uri).origin : null;
    } catch {
      uriOrigin = null;
    }
    if (uriOrigin !== exp.origin) throw authError(401, 'The message URI does not belong to this explorer.');
    if (m.chainId !== chain.id) throw authError(401, `The message is for chain ${m.chainId}, not ${chain.id}.`);
    const issued = m.issuedAt ? m.issuedAt.getTime() / 1000 : 0;
    if (!issued || issued > now() + 60 || issued < now() - NONCE_TTL) throw authError(401, 'The sign-in request expired. Try again.');
    if (m.expirationTime && m.expirationTime.getTime() / 1000 < now()) throw authError(401, 'The sign-in request expired. Try again.');
    if (!Q.takeNonce.run(m.nonce, now() - NONCE_TTL).changes) throw authError(401, 'Unknown or already used sign-in request. Try again.');
    let valid = await verifyMessage({ address: m.address, message, signature }).catch(() => false);
    if (!valid) {
      const code = await client.getCode({ address: m.address }).catch(() => null);
      if (code && code !== '0x') {
        valid = await client.verifyMessage({ address: m.address, message, signature }).catch(() => false);
      }
    }
    if (!valid) throw authError(401, 'The signature does not match the address.');
    const address = getAddress(m.address).toLowerCase();
    const token = crypto.randomBytes(32).toString('base64url');
    Q.addSession.run(sha256(token), address, now(), now() + SESSION_TTL);
    return {
      body: { address },
      cookie: `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL}${secure ? '; Secure' : ''}`,
    };
  }

  function logout(req) {
    const s = sessionOf(req);
    if (s) Q.dropSession.run(sha256(s.token));
    return `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`;
  }

  function checkSameSite(req) {
    const type = String(req.headers['content-type'] || '');
    if (!type.startsWith('application/json')) throw authError(415, 'Send JSON.');
    const origin = req.headers.origin;
    if (origin && origin !== expected(req).origin) throw authError(403, 'Cross-site request refused.');
  }

  return { nonce, login, logout, sessionOf, checkSameSite, expected };
}

module.exports = { createAuth };
