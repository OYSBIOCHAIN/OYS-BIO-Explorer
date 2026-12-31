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

// The network a client is in. An IPv6 /64 (ipKey) is one client, but one
// subscriber or one free tunnel broker account holds a whole /48 (65,536 /64s), so a limit that counts /64s alone can be taken
// over from one /48. IPv6: the /48; IPv4: the address itself (as ipKey).
function netKey(ip) {
  const k = ipKey(ip);
  return k.endsWith('::/64') ? k.split(':').slice(0, 3).join(':') + '::/48' : k;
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

// An optional proof of work instead of a captcha (no third party, no tracking). With FAUCET_POW_BITS above 0 a request carries
// pow = { ts, nonce }: sha256("oysbio-faucet:<chainId>:<address lowercase>:<ts>:<nonce>") must start with that many zero bits and
// ts must be within POW_WINDOW seconds of the server clock. The work is bound to the address, so one solution serves one address
// once (the address limit is 24 hours). 0 (the default) = off.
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

// FAUCET_POW_ALGORITHM=scrypt asks for a proof of work that
// needs memory (8 MB a try), so a fast machine gains little over a phone. pow = { alg: 'scrypt', ts, nonce } and
// scrypt(powMessage, SCRYPT.salt, N, r, p, 32 bytes) must start with the asked number of zero bits. The number rises by 2 (four
// times the work) for every request the connection made in the waiting time, and by 1 for every FAUCET_POW_STEP requests of
// everybody in the hour before ts; at most 6 above FAUCET_POW_BITS.
const SCRYPT = { salt: 'oysbio-faucet-v2', N: 8192, r: 8, p: 1 };
const SCRYPT_WINDOW = 1800;
const POW_RELOAD = 'reload the page and try again.';
function scryptPowForm(pow, now) {
  if (!pow || typeof pow !== 'object') return `This faucet asks your browser for a proof of work; ${POW_RELOAD}`;
  if (pow.alg !== 'scrypt') return `This faucet asks for a newer proof of work (scrypt). In a browser ${POW_RELOAD} With the SDK, update @oysbio/sdk.`;
  if (!Number.isInteger(pow.ts) || typeof pow.nonce !== 'string' || !/^[0-9]{1,16}$/.test(pow.nonce)) return `The proof of work is not valid; ${POW_RELOAD}`;
  if (pow.ts > now + 60 || now - pow.ts > SCRYPT_WINDOW) return `The proof of work is too old; ${POW_RELOAD}`;
  return null;
}
const scryptPowBits = (chainId, address, pow) => new Promise((ok, no) => {
  const { salt, N, r, p } = SCRYPT;
  crypto.scrypt(powMessage(chainId, address, pow.ts, pow.nonce), salt, 32, { N, r, p, maxmem: 32 * 1024 * 1024 }, (e, h) => (e ? no(e) : ok(zeroBits(h.toString('hex')))));
});

function createFaucet({ NETWORK, network, ROOT, DATA_DIR, db, rpc, systemContracts, envFor, httpError, rateLimit, readJson, clientIp, log, logos }) {
  const off = { apiInfo: () => ({ available: false, reason: network.testnet ? 'The faucet is not set up on this server.' : 'The faucet is for the testnet only.' }), apiDrip: () => { throw httpError(404, 'The faucet is for the testnet only.'); }, metrics: () => ({ faucet: false, balance: null }) };
  if (!network.testnet || String(envFor('FAUCET', NETWORK) || '').toLowerCase() === 'off') return off;
  const keyDir = envFor('FAUCET_KEY_DIR', NETWORK) || path.join(ROOT, 'keys', NETWORK, 'faucet');
  // with SIGNER_SOCKET set the key stays in oysbio-keysigner and is never opened here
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
  // FAUCET_DAILY=off: no limit on the requests of a day (the proof of work gets harder instead)
  const DAILY = String(envFor('FAUCET_DAILY', NETWORK) || '').toLowerCase() === 'off' ? Infinity : num('FAUCET_DAILY', 1000);
  // how long an address and a connection wait between two drips, in hours (24 = once a day). The daily limit of the whole faucet
  // always counts 24 hours
  const WAIT_HOURS = Math.min(24 * 90, Math.max(1, Math.round(num('FAUCET_WAIT_HOURS', 24))));
  const WAIT = WAIT_HOURS * 3600;
  const LAST = WAIT_HOURS >= 48 && WAIT_HOURS % 24 === 0 ? `${WAIT_HOURS / 24} days` : `${WAIT_HOURS} hour${WAIT_HOURS > 1 ? 's' : ''}`;
  // drips per network (IPv6 /48) per 24 hours, so many /64s of one /48 cannot take the whole daily limit
  const PER_NET = Math.max(PER_IP, num('FAUCET_PER_NET', 10));
  const POW_SCRYPT = String(envFor('FAUCET_POW_ALGORITHM', NETWORK) || '').toLowerCase() === 'scrypt';
  const POW_BITS = Math.min(POW_SCRYPT ? 14 : 28, Math.floor(num('FAUCET_POW_BITS', 0)));
  const POW_STEP = num('FAUCET_POW_STEP', 100);
  // above this price of gas the faucet sends nothing (the drip is not counted), and no transfer or mint is given more than
  // FAUCET_MAX_GAS gas
  const MAX_FEE = BigInt(Math.round(num('FAUCET_MAX_GWEI', 50) * 1e9));
  const MAX_GAS = BigInt(Math.round(num('FAUCET_MAX_GAS', 1_000_000)));
  const saltFile = path.join(DATA_DIR, 'faucet-salt');
  if (!fs.existsSync(saltFile)) fs.writeFileSync(saltFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  const salt = fs.readFileSync(saltFile, 'utf8').trim();
  const ipHash = (ip) => crypto.createHash('sha256').update(salt + '|' + ipKey(ip)).digest('hex');
  const netHash = (ip) => crypto.createHash('sha256').update(salt + '|net|' + netKey(ip)).digest('hex');

  db.exec(`CREATE TABLE IF NOT EXISTS faucet_drips (id INTEGER PRIMARY KEY, address TEXT NOT NULL, ip TEXT NOT NULL, at INTEGER NOT NULL, tx TEXT, token_tx TEXT);
           CREATE INDEX IF NOT EXISTS faucet_drips_addr ON faucet_drips(address, at);
           CREATE INDEX IF NOT EXISTS faucet_drips_ip ON faucet_drips(ip, at);`);
  // the network of each drip (a salted hash, as ip); older rows have none and do not count for it
  if (!db.prepare('PRAGMA table_info(faucet_drips)').all().some((c) => c.name === 'net')) db.exec('ALTER TABLE faucet_drips ADD COLUMN net TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS faucet_drips_net ON faucet_drips(net, at)');
  const Q = {
    byAddr: db.prepare('SELECT at FROM faucet_drips WHERE address = ? AND at > ? ORDER BY at DESC LIMIT 1'),
    byIp: db.prepare('SELECT COUNT(*) AS n, MIN(at) AS first FROM faucet_drips WHERE ip = ? AND at > ?'),
    byNet: db.prepare('SELECT COUNT(*) AS n, MIN(at) AS first FROM faucet_drips WHERE net = ? AND at > ?'),
    day: db.prepare('SELECT COUNT(*) AS n FROM faucet_drips WHERE at > ?'),
    ipThen: db.prepare('SELECT COUNT(*) AS n FROM faucet_drips WHERE ip = ? AND at > ? AND at <= ?'),
    allThen: db.prepare('SELECT COUNT(*) AS n FROM faucet_drips WHERE at > ? AND at <= ?'),
    add: db.prepare('INSERT INTO faucet_drips (address, ip, net, at, tx, token_tx) VALUES (?, ?, ?, ?, ?, ?)'),
    done: db.prepare('UPDATE faucet_drips SET tx = ?, token_tx = ? WHERE id = ?'),
    release: db.prepare('DELETE FROM faucet_drips WHERE id = ?'),
    forget: db.prepare("UPDATE faucet_drips SET ip = '', net = NULL WHERE at < ? AND ip <> ''"),
  };
  const now = () => Math.floor(Date.now() / 1000);
  // which connection a drip came from is kept only while the limits need it (the wait, and the oldest proof of work)
  let forgotAt = 0;
  function forget() {
    if (now() - forgotAt < 3600) return;
    forgotAt = now();
    try { Q.forget.run(now() - WAIT - 3600); } catch (e) { log(`Faucet: old connections could not be cleared: ${e.message}`); }
  }
  forget();
  log(`Faucet on: ${account.address}, ${formatEther(AMOUNT)} ${network.symbol} per address per ${LAST}`);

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

  // the zero bits a scrypt proof made at the time ts needs for this connection. It is counted at ts, so a request of somebody
  // else while the browser works does not make finished work worthless
  const bitsFor = (ip, ts) => Math.min(POW_BITS + 6, POW_BITS + 2 * Q.ipThen.get(ip, ts - WAIT, ts).n + Math.floor(Q.allThen.get(ts - 3600, ts).n / POW_STEP));
  let checking = 0;
  async function checkScrypt(ip, addr, pow) {
    if (checking >= 8) throw httpError(503, 'The faucet is busy. Try again in a minute.');
    checking++;
    try {
      if ((await scryptPowBits(network.chainId, addr, pow)) < bitsFor(ip, pow.ts)) throw httpError(400, `The proof of work is not valid; ${POW_RELOAD}`);
    } finally {
      checking--;
    }
  }

  let chain = Promise.resolve();
  const serial = (fn) => {
    const p = chain.then(fn, fn);
    chain = p.catch(() => {});
    return p;
  };
  // A send whose answer is lost (a timeout, a dropped connection) may still reach the
  // chain. send() -> the transaction hash; a failure carries sent: false only when the transaction certainly did not leave
  // (refused or failed before it was signed, or the node answered with an error and does not have it). Any other failure may have
  // gone out, and carries its hash where it is known.
  const SEND_MS = 15000;
  const notSent = (e) => Object.assign(e instanceof Error ? e : new Error(String(e)), { sent: false });
  async function known(hash) {
    // true: the node has it (pending or mined); false: it does not; null: the node cannot be asked
    try {
      return !!(await rpc('eth_getTransactionByHash', [hash], { timeoutMs: SEND_MS }));
    } catch {
      return null;
    }
  }
  async function send({ to, value = 0n, data }) {
    if (account.remote) {
      try {
        return await account.send({ to, value, data });
      } catch (e) {
        // a refusal of the signer's policy, or a node error before anything was signed (no hash): nothing left
        if (e && e.signer && e.signer !== 'error' && !e.hash) throw notSent(e);
        // the signer could not be reached at all
        if (e && !e.signer && ['ENOENT', 'ECONNREFUSED'].includes(e.code)) throw notSent(e);
        // signed, then the node failed (or no answer in time): sent if the node has it, else it stays open
        if (e && e.hash && (await known(e.hash)) === true) return e.hash;
        throw e;
      }
    }
    let raw;
    try {
      const [nonce, fee, gas] = await Promise.all([
        rpc('eth_getTransactionCount', [account.address, 'pending']),
        rpc('eth_gasPrice'),
        data ? rpc('eth_estimateGas', [{ from: account.address, to, data }]) : Promise.resolve('0x5208'),
      ]);
      // the price of gas and the gas are capped; nothing is signed above them
      if (BigInt(fee) > MAX_FEE) throw new Error(`gas costs ${BigInt(fee)} wei now, above the faucet's limit of ${MAX_FEE}`);
      const limit = (BigInt(gas) * 12n) / 10n;
      if (limit > MAX_GAS) throw new Error(`the transaction needs ${limit} gas, above the faucet's limit of ${MAX_GAS}`);
      const tip = 1_000_000_000n;
      const most = BigInt(fee) * 2n + tip;
      const ceil = MAX_FEE > BigInt(fee) + tip ? MAX_FEE : BigInt(fee) + tip;
      const maxFee = most < ceil ? most : ceil;
      raw = await account.signTransaction({
        type: 'eip1559', chainId: network.chainId, nonce: Number(BigInt(nonce)), to, value, data,
        gas: limit, maxFeePerGas: maxFee, maxPriorityFeePerGas: tip,
      });
    } catch (e) {
      throw notSent(e);
    }
    const hash = keccak256(raw);
    try {
      return await rpc('eth_sendRawTransaction', [raw], { timeoutMs: SEND_MS });
    } catch (e) {
      const err = e instanceof Error ? e : new Error(String(e));
      // the connection to the node was refused: nothing was delivered
      if (err.cause && err.cause.code === 'ECONNREFUSED') throw notSent(err);
      const has = await known(hash);
      if (has === true) return hash;
      // the node answered with an error (it refused it) and does not have it
      if (has === false && typeof err.code === 'number') throw notSent(err);
      throw Object.assign(err, { hash });
    }
  }

  // the last balance read, for the metrics (oysbio_explorer_faucet_balance)
  let lastBal = null;
  let lastBalAt = 0;
  const seen = (v) => { lastBal = v; lastBalAt = Date.now(); return v; };

  async function apiInfo(req) {
    const bal = seen(BigInt(await rpc('eth_getBalance', [account.address, 'latest'])));
    const tokens = testTokens();
    const t = tokens.find((x) => x.key === 'TUSD') || null;
    // Each coin's picture (its own on-chain contractURI), so the page can show what arrives.
    if (logos) await Promise.all(tokens.map(async (x) => { x.logo = await logos.get(x.address).catch(() => null); }));
    return {
      available: bal >= AMOUNT, network: network.name, symbol: network.symbol, address: account.address.toLowerCase(),
      amount: formatEther(AMOUNT), balance: formatEther(bal), low: bal < AMOUNT * 20n,
      token: t ? { address: t.address, symbol: t.symbol, decimals: t.decimals, amount: t.amount } : null,
      tokens: tokens.map(({ key, ...x }) => x),
      // perIpPerDay and perNetworkPerDay keep their names for older clients; they count over perAddressHours
      limits: { perAddressHours: WAIT_HOURS, perIpPerDay: PER_IP, perNetworkPerDay: PER_NET, dailyTotal: Number.isFinite(DAILY) ? DAILY : null, maxBalance: formatEther(MAX_BALANCE) },
      ...(POW_BITS > 0 && POW_SCRYPT ? { pow: { algorithm: 'scrypt', bits: req ? bitsFor(ipHash(clientIp(req)), now()) : POW_BITS, ...SCRYPT, windowSeconds: SCRYPT_WINDOW, chainId: network.chainId, message: 'oysbio-faucet:<chainId>:<address lowercase>:<ts>:<nonce>', serverTime: now() } }
        : POW_BITS > 0 ? { pow: { algorithm: 'sha256', bits: POW_BITS, windowSeconds: POW_WINDOW, chainId: network.chainId, message: 'oysbio-faucet:<chainId>:<address lowercase>:<ts>:<nonce>', serverTime: now() } } : {}),
    };
  }

  const hoursUntil = (at) => Math.max(1, Math.ceil((at + WAIT - now()) / 3600));
  const plural = (h) => (h >= 48 ? `${Math.ceil(h / 24)} days` : `${h} hour${h > 1 ? 's' : ''}`);
  function checkIp(ip) {
    const r = Q.byIp.get(ip, now() - WAIT);
    if (r.n < PER_IP) return;
    throw httpError(429, PER_IP === 1
      ? `This connection (IP address) already received ${network.symbol} in the last ${LAST}. Try again in about ${plural(hoursUntil(r.first))}.`
      : `This connection (IP address) already used the faucet ${PER_IP} times in the last ${LAST}. Try again in about ${plural(hoursUntil(r.first))}.`);
  }
  function checkNet(net) {
    const r = Q.byNet.get(net, now() - WAIT);
    if (r.n < PER_NET) return;
    throw httpError(429, `Your network (your provider's block of addresses) already used the faucet ${PER_NET} times in the last ${LAST}. Try again in about ${plural(hoursUntil(r.first))}.`);
  }

  async function apiDrip(req) {
    rateLimit(req, 'faucet', 20, 3600);
    const body = await readJson(req);
    const to = String(body.address || '').trim();
    if (!RE_ADDR.test(to)) throw httpError(400, 'Enter a wallet address (0x followed by 40 hex characters).');
    const addr = to.toLowerCase();
    if (addr === account.address.toLowerCase()) throw httpError(400, 'That is the faucet itself.');
    const t0 = now();
    const powError = POW_BITS > 0 && POW_SCRYPT ? scryptPowForm(body.pow, t0) : checkPow({ bits: POW_BITS, chainId: network.chainId, address: addr, pow: body.pow, now: t0 });
    if (powError) throw httpError(400, powError);
    const last = Q.byAddr.get(addr, t0 - WAIT);
    if (last) {
      throw httpError(429, `This address already received ${network.symbol} in the last ${LAST}. Try again in about ${plural(hoursUntil(last.at))}.`);
    }
    const ip = ipHash(clientIp(req));
    const net = netHash(clientIp(req));
    checkIp(ip);
    checkNet(net);
    if (Q.day.get(t0 - DAY).n >= DAILY) throw httpError(503, 'The faucet reached its daily limit. Try again tomorrow.');
    // the heavy check comes last: only for an address and a connection that may still ask
    if (POW_BITS > 0 && POW_SCRYPT) await checkScrypt(ip, addr, body.pow);
    const has = BigInt(await rpc('eth_getBalance', [addr, 'latest']));
    if (has >= MAX_BALANCE) throw httpError(400, `This address already holds ${formatEther(has)} ${network.symbol}, which is enough for testing.`);
    return serial(async () => {
      forget();
      if (Q.byAddr.get(addr, now() - WAIT)) throw httpError(429, `This address already received ${network.symbol} in the last ${LAST}.`);
      checkIp(ip);
      checkNet(net);
      if (Q.day.get(now() - DAY).n >= DAILY) throw httpError(503, 'The faucet reached its daily limit. Try again tomorrow.');
      const bal = seen(BigInt(await rpc('eth_getBalance', [account.address, 'pending'])));
      if (bal < AMOUNT + parseEther('0.1')) throw httpError(503, 'The faucet is empty right now. Try again later.');
      // L1: the drip is recorded before the coin is sent, so it counts for the address, the connection and the day even
      // when the answer of the send is lost or the server stops halfway; it is taken back only when nothing went out
      const id = Q.add.run(addr, ip, net, now(), null, null).lastInsertRowid;
      let txHash;
      try {
        txHash = await send({ to: getAddress(addr), value: AMOUNT });
      } catch (e) {
        if (e && e.sent === false) {
          Q.release.run(id);
          throw e;
        }
        if (e && typeof e.hash === 'string') Q.done.run(e.hash, null, id);
        log(`Faucet: the transfer to ${addr} may have gone out${e && e.hash ? ` (${e.hash})` : ''}; it counts as given: ${e && e.message}`);
        throw httpError(503, 'The faucet could not confirm the transfer. Check your wallet in a few minutes before asking again.');
      }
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
      Q.done.run(txHash, tokens.length ? tokens.map((x) => x.txHash).join(',') : null, id);
      log(`Faucet: ${formatEther(AMOUNT)} ${network.symbol} + ${tokens.length} test tokens to ${addr} (${txHash})`);
      return { ok: true, address: addr, amount: formatEther(AMOUNT), symbol: network.symbol, txHash, token, tokens };
    });
  }

  // for the alerts (OysbioFaucetLow); the balance is read again in the background when it is older than a minute
  function metrics() {
    forget();
    if (Date.now() - lastBalAt > 60_000) rpc('eth_getBalance', [account.address, 'latest']).then((v) => seen(BigInt(v)), () => {});
    let drips = null;
    try { drips = Q.day.get(now() - DAY).n; } catch { /* the next scrape */ }
    return { faucet: true, balance: lastBal == null ? null : Number(formatEther(lastBal)), amount: Number(formatEther(AMOUNT)), drips24h: drips, dailyLimit: Number.isFinite(DAILY) ? DAILY : null };
  }

  return { apiInfo, apiDrip, metrics, address: account.address };
}

module.exports = { createFaucet, decryptKeystore, ipKey, netKey, checkPow, powMessage, zeroBits, SCRYPT };
