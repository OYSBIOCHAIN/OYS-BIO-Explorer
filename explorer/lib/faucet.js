const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const { keccak256, concat, bytesToHex, encodeFunctionData, parseAbi, parseEther, formatEther, parseUnits, getAddress } = require('viem');
const { privateKeyToAccount } = require('viem/accounts');
const { remoteAccount } = require('./signer-client.js');

const RE_ADDR = /^0x[0-9a-fA-F]{40}$/;
const DAY = 86400;
const MINT_ABI = parseAbi(['function mint(address to, uint256 amount)']);

function ipKey(ip) {
  let s = String(ip || '?').trim().toLowerCase().split('%')[0];
  const mapped = s.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped) return mapped[1];
  if (!net.isIPv6(s)) return s;
  const last = s.slice(s.lastIndexOf(':') + 1);
  if (last.includes('.')) {
    const b = last.split('.').map(Number);
    s = s.slice(0, s.lastIndexOf(':') + 1) + ((b[0] << 8) | b[1]).toString(16) + ':' + ((b[2] << 8) | b[3]).toString(16);
  }
  const [head, tail] = s.includes('::') ? s.split('::') : [s, null];
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = tail === null ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
  return groups.slice(0, 4).map((g) => parseInt(g || '0', 16).toString(16)).join(':') + '::/64';
}

function decryptKeystore(json, password) {
  const k = JSON.parse(json);
  const c = k.crypto || k.Crypto;
  const salt = Buffer.from(c.kdfparams.salt, 'hex');
  let dk;
  if (c.kdf === 'scrypt') {
    const { n, r, p, dklen } = c.kdfparams;
    dk = crypto.scryptSync(Buffer.from(password, 'utf8'), salt, dklen, { N: n, r, p, maxmem: 512 * 1024 * 1024 });
  } else if (c.kdf === 'pbkdf2') {
    dk = crypto.pbkdf2Sync(Buffer.from(password, 'utf8'), salt, c.kdfparams.c, c.kdfparams.dklen, 'sha256');
  } else throw new Error(`unsupported kdf ${c.kdf}`);
  const ct = Buffer.from(c.ciphertext, 'hex');
  const mac = keccak256(concat([bytesToHex(dk.subarray(16, 32)), bytesToHex(ct)])).slice(2);
  if (mac !== c.mac.toLowerCase()) throw new Error('wrong keystore password');
  const d = crypto.createDecipheriv('aes-128-ctr', dk.subarray(0, 16), Buffer.from(c.cipherparams.iv, 'hex'));
  return '0x' + Buffer.concat([d.update(ct), d.final()]).toString('hex');
}

// OYS-311 (24 Dec 2026): an optional proof of work instead of a captcha (no third party, no tracking). With FAUCET_POW_BITS
// above 0 a request carries pow = { ts, nonce }: sha256("oysbio-faucet:<chainId>:<address lowercase>:<ts>:<nonce>") must start
// with that many zero bits and ts must be within POW_WINDOW seconds of the server clock. The work is bound to the address,
// so one solution serves one address once (the address limit is 24 hours). 0 (the default) = off, as before.
const POW_WINDOW = 600;
function powMessage(chainId, address, ts, nonce) { return `oysbio-faucet:${chainId}:${String(address).toLowerCase()}:${ts}:${nonce}`; }
function zeroBits(hex) {
  let n = 0;
  for (const c of hex) { const v = parseInt(c, 16); if (v === 0) { n += 4; continue; } return n + Math.clz32(v) - 28; }
  return n;
}
function checkPow({ bits, chainId, address, pow, now }) {
  if (!(bits > 0)) return null;
  if (!pow || typeof pow !== 'object') return 'This faucet asks your browser for a short proof of work; reload the page and try again.';
  const ts = Number(pow.ts), nonce = String(pow.nonce ?? '');
  if (!Number.isInteger(ts) || !/^[0-9]{1,16}$/.test(nonce)) return 'The proof of work is not valid; reload the page and try again.';
  if (Math.abs(now - ts) > POW_WINDOW) return 'The proof of work is too old; reload the page and try again.';
  const h = crypto.createHash('sha256').update(powMessage(chainId, address, ts, nonce)).digest('hex');
  return zeroBits(h) >= bits ? null : 'The proof of work is not valid; reload the page and try again.';
}

function createFaucet({ NETWORK, network, ROOT, DATA_DIR, db, rpc, systemContracts, envFor, httpError, rateLimit, readJson, clientIp, log, logos }) {
  const off = { apiInfo: () => ({ available: false, reason: network.testnet ? 'The faucet is not set up on this server.' : 'The faucet is for the testnet only.' }), apiDrip: () => { throw httpError(404, 'The faucet is for the testnet only.'); } };
  if (!network.testnet || String(envFor('FAUCET', NETWORK) || '').toLowerCase() === 'off') return off;
  const keyDir = envFor('FAUCET_KEY_DIR', NETWORK) || path.join(ROOT, 'keys', NETWORK, 'faucet');
  // OYS-71: with SIGNER_SOCKET set the key stays in oysbio-keysigner and is never opened here
  let account = remoteAccount({ envFor, NETWORK, role: 'faucet', chainId: network.chainId, log });
  if (account === null) return off;
  if (!account) try {
    const file = fs.readdirSync(keyDir).find((f) => f.startsWith('UTC--'));
    if (!file) return off;
    account = privateKeyToAccount(decryptKeystore(fs.readFileSync(path.join(keyDir, file), 'utf8'), fs.readFileSync(path.join(keyDir, 'password.txt'), 'utf8').trim()));
  } catch (e) {
    if (e.code !== 'ENOENT') log(`Faucet off: the key in ${keyDir} could not be opened (${e.message})`);
    return off;
  }
  const num = (name, d) => {
    const v = Number(envFor(name, NETWORK));
    return Number.isFinite(v) && v > 0 ? v : d;
  };
  const AMOUNT = parseEther(String(num('FAUCET_AMOUNT', 0.1)));
  const TOKEN_AMOUNT = num('FAUCET_TOKEN_AMOUNT', 1000);
  const MAX_BALANCE = parseEther(String(num('FAUCET_MAX_BALANCE', 100)));
  const PER_IP = num('FAUCET_PER_IP', 1);
  const DAILY = num('FAUCET_DAILY', 1000);
  const POW_BITS = Math.min(28, Math.floor(num('FAUCET_POW_BITS', 0)));
  const saltFile = path.join(DATA_DIR, 'faucet-salt');
  if (!fs.existsSync(saltFile)) fs.writeFileSync(saltFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  const salt = fs.readFileSync(saltFile, 'utf8').trim();
  const ipHash = (ip) => crypto.createHash('sha256').update(salt + '|' + ipKey(ip)).digest('hex');

  db.exec(`CREATE TABLE IF NOT EXISTS faucet_drips (id INTEGER PRIMARY KEY, address TEXT NOT NULL, ip TEXT NOT NULL, at INTEGER NOT NULL, tx TEXT, token_tx TEXT);
           CREATE INDEX IF NOT EXISTS faucet_drips_addr ON faucet_drips(address, at);
           CREATE INDEX IF NOT EXISTS faucet_drips_ip ON faucet_drips(ip, at);`);
  const Q = {
    byAddr: db.prepare('SELECT at FROM faucet_drips WHERE address = ? AND at > ? ORDER BY at DESC LIMIT 1'),
    byIp: db.prepare('SELECT COUNT(*) AS n, MIN(at) AS first FROM faucet_drips WHERE ip = ? AND at > ?'),
    day: db.prepare('SELECT COUNT(*) AS n FROM faucet_drips WHERE at > ?'),
    add: db.prepare('INSERT INTO faucet_drips (address, ip, at, tx, token_tx) VALUES (?, ?, ?, ?, ?)'),
  };
  const now = () => Math.floor(Date.now() / 1000);
  log(`Faucet on: ${account.address}, ${formatEther(AMOUNT)} ${network.symbol} per address per 24 hours`);

  // The test tokens the faucet hands out: tUSD (FAUCET_TOKEN_AMOUNT) and every test coin stand-in (tUSDC,
  // tUSDT, tETH, tBNB, tSOL, tBTC) at the amount the registry gives it. All are testnet-only and have no value.
  function testTokens() {
    const r = systemContracts();
    const list = [];
    for (const [key, t] of Object.entries((r && r.testTokens) || {})) {
      if (!t || !RE_ADDR.test(t.address) || !Number.isInteger(t.decimals)) continue;
      const amount = key === 'TUSD' ? String(TOKEN_AMOUNT) : /^\d+(\.\d+)?$/.test(String(t.faucet || '')) ? String(t.faucet) : null;
      if (amount && Number(amount) > 0) list.push({ key, address: t.address.toLowerCase(), symbol: t.symbol, name: t.name, decimals: t.decimals, amount });
    }
    return list;
  }

  let chain = Promise.resolve();
  const serial = (fn) => {
    const p = chain.then(fn, fn);
    chain = p.catch(() => {});
    return p;
  };
  async function send({ to, value = 0n, data }) {
    if (account.remote) return account.send({ to, value, data });
    const [nonce, fee, gas] = await Promise.all([
      rpc('eth_getTransactionCount', [account.address, 'pending']),
      rpc('eth_gasPrice'),
      data ? rpc('eth_estimateGas', [{ from: account.address, to, data }]) : Promise.resolve('0x5208'),
    ]);
    const tip = 1_000_000_000n;
    const maxFee = BigInt(fee) * 2n + tip;
    const raw = await account.signTransaction({
      type: 'eip1559', chainId: network.chainId, nonce: Number(BigInt(nonce)), to, value, data,
      gas: (BigInt(gas) * 12n) / 10n, maxFeePerGas: maxFee, maxPriorityFeePerGas: tip,
    });
    return rpc('eth_sendRawTransaction', [raw]);
  }

  async function apiInfo() {
    const bal = BigInt(await rpc('eth_getBalance', [account.address, 'latest']));
    const tokens = testTokens();
    const t = tokens.find((x) => x.key === 'TUSD') || null;
    // Each coin's picture (its own on-chain contractURI), so the page can show what arrives.
    if (logos) await Promise.all(tokens.map(async (x) => { x.logo = await logos.get(x.address).catch(() => null); }));
    return {
      available: bal >= AMOUNT, network: network.name, symbol: network.symbol, address: account.address.toLowerCase(),
      amount: formatEther(AMOUNT), balance: formatEther(bal), low: bal < AMOUNT * 20n,
      token: t ? { address: t.address, symbol: t.symbol, decimals: t.decimals, amount: t.amount } : null,
      tokens: tokens.map(({ key, ...x }) => x),
      limits: { perAddressHours: 24, perIpPerDay: PER_IP, dailyTotal: DAILY, maxBalance: formatEther(MAX_BALANCE) },
      ...(POW_BITS > 0 ? { pow: { algorithm: 'sha256', bits: POW_BITS, windowSeconds: POW_WINDOW, chainId: network.chainId, message: 'oysbio-faucet:<chainId>:<address lowercase>:<ts>:<nonce>', serverTime: now() } } : {}),
    };
  }

  const hoursUntil = (at) => Math.max(1, Math.ceil((at + DAY - now()) / 3600));
  const plural = (h) => `${h} hour${h > 1 ? 's' : ''}`;
  function checkIp(ip) {
    const r = Q.byIp.get(ip, now() - DAY);
    if (r.n < PER_IP) return;
    throw httpError(429, PER_IP === 1
      ? `This connection (IP address) already received ${network.symbol} in the last 24 hours. Try again in about ${plural(hoursUntil(r.first))}.`
      : `This connection (IP address) already used the faucet ${PER_IP} times in the last 24 hours. Try again in about ${plural(hoursUntil(r.first))}.`);
  }

  async function apiDrip(req) {
    rateLimit(req, 'faucet', 20, 3600);
    const body = await readJson(req);
    const to = String(body.address || '').trim();
    if (!RE_ADDR.test(to)) throw httpError(400, 'Enter a wallet address (0x followed by 40 hex characters).');
    const addr = to.toLowerCase();
    if (addr === account.address.toLowerCase()) throw httpError(400, 'That is the faucet itself.');
    const t0 = now();
    const powError = checkPow({ bits: POW_BITS, chainId: network.chainId, address: addr, pow: body.pow, now: t0 });
    if (powError) throw httpError(400, powError);
    const last = Q.byAddr.get(addr, t0 - DAY);
    if (last) {
      throw httpError(429, `This address already received ${network.symbol} in the last 24 hours. Try again in about ${plural(hoursUntil(last.at))}.`);
    }
    const ip = ipHash(clientIp(req));
    checkIp(ip);
    if (Q.day.get(t0 - DAY).n >= DAILY) throw httpError(503, 'The faucet reached its daily limit. Try again tomorrow.');
    const has = BigInt(await rpc('eth_getBalance', [addr, 'latest']));
    if (has >= MAX_BALANCE) throw httpError(400, `This address already holds ${formatEther(has)} ${network.symbol}, which is enough for testing.`);
    return serial(async () => {
      if (Q.byAddr.get(addr, now() - DAY)) throw httpError(429, `This address already received ${network.symbol} in the last 24 hours.`);
      checkIp(ip);
      if (Q.day.get(now() - DAY).n >= DAILY) throw httpError(503, 'The faucet reached its daily limit. Try again tomorrow.');
      const bal = BigInt(await rpc('eth_getBalance', [account.address, 'pending']));
      if (bal < AMOUNT + parseEther('0.1')) throw httpError(503, 'The faucet is empty. The OysBio team has been notified; try again later.');
      const txHash = await send({ to: getAddress(addr), value: AMOUNT });
      const tokens = [];
      for (const t of testTokens()) {
        try {
          const tokenTx = await send({ to: getAddress(t.address), data: encodeFunctionData({ abi: MINT_ABI, functionName: 'mint', args: [getAddress(addr), parseUnits(t.amount, t.decimals)] }) });
          tokens.push({ address: t.address, symbol: t.symbol, amount: t.amount, txHash: tokenTx });
        } catch (e) {
          log(`Faucet: minting ${t.symbol} failed: ${e.message}`);
        }
      }
      const token = tokens.find((x) => x.symbol === 'tUSD') || null;
      Q.add.run(addr, ip, now(), txHash, tokens.length ? tokens.map((x) => x.txHash).join(',') : null);
      log(`Faucet: ${formatEther(AMOUNT)} ${network.symbol} + ${tokens.length} test tokens to ${addr} (${txHash})`);
      return { ok: true, address: addr, amount: formatEther(AMOUNT), symbol: network.symbol, txHash, token, tokens };
    });
  }

  return { apiInfo, apiDrip, address: account.address };
}

module.exports = { createFaucet, decryptKeystore, ipKey, checkPow, powMessage, zeroBits };
