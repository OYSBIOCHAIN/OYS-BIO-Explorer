'use strict';
// The explorer's side of oysbio-keysigner (OYS-71, OYS-100, OYS-112). With SIGNER_SOCKET (or SIGNER_SOCKET_<NETWORK>)
// set, the faucet, privacy relayer/postman, mining relayer, names relay and chat relay never open a key: they get a "remote account" here with
// the role's address (read from the signer's public addresses file) and a send({ to, value, data }) that asks the signer
// to check, sign and send. Without SIGNER_SOCKET nothing changes: the modules open their keystores as before.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const RE_ADDR = /^0x[0-9a-fA-F]{40}$/;

function request(socketPath, method, urlPath, body, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const payload = body == null ? null : JSON.stringify(body);
    const req = http.request({
      socketPath, method, path: urlPath, timeout: timeoutMs,
      headers: payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {},
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let j = null;
        try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
        if (res.statusCode === 200 && j) return resolve(j);
        const e = new Error((j && j.error) || `signer answered ${res.statusCode}`);
        e.signer = (j && j.code) || 'error';
        e.signerStatus = res.statusCode;
        if (j && typeof j.data === 'string') e.data = j.data;
        // signed before the node failed (round 2): the hash, nonce and gas of that transaction
        if (j && typeof j.hash === 'string') Object.assign(e, { hash: j.hash, nonce: j.nonce, gas: j.gas });
        reject(e);
      });
    });
    req.on('timeout', () => req.destroy(new Error('the signer did not answer in time')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// undefined: SIGNER_SOCKET is not set (use the key as before); null: set, but the role is not available (the module
// turns that feature off, as when its key is missing); otherwise { address, remote: true, send }.
function remoteAccount({ envFor, NETWORK, role, chainId, log = () => {} }) {
  const socket = String(envFor('SIGNER_SOCKET', NETWORK) || '').trim();
  if (!socket) return undefined;
  const file = String(envFor('SIGNER_ADDRESSES', NETWORK) || '').trim() || path.join(path.dirname(socket), 'addresses.json');
  let entry;
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    entry = j && j.roles && j.roles[role];
  } catch (e) {
    log(`Signer: ${file} could not be read (${e.code || e.message}); ${role} off`);
    return null;
  }
  if (!entry || !RE_ADDR.test(String(entry.address || ''))) {
    log(`Signer: the signer has no ${role} role; ${role} off`);
    return null;
  }
  if (Number(entry.chainId) !== Number(chainId)) {
    log(`Signer: the ${role} role signs for chain ${entry.chainId}, this network is ${chainId}; ${role} off`);
    return null;
  }
  const address = entry.address;
  return {
    address, remote: true, role,
    // -> the transaction hash. Errors carry .signer (the refusal code, or 'rpc') and .data (revert data) when known.
    async send({ to, value = 0n, data }) {
      const out = await request(socket, 'POST', `/v1/role/${role}/send`, { from: address, chainId: Number(chainId), to, value: BigInt(value).toString(), data: data || '0x' });
      return out.hash;
    },
    // -> { hash, nonce, gas, maxFeePerGas }. pin: { nonce, gas } of an earlier answer, to sign again in that slot
    // (chat-relay only; the signer refuses a mined or gap nonce).
    async sendFull({ to, data, pin = null }) {
      const body = { from: address, chainId: Number(chainId), to, value: '0', data: data || '0x' };
      if (pin) Object.assign(body, { nonce: Number(pin.nonce), gas: BigInt(pin.gas).toString() });
      return request(socket, 'POST', `/v1/role/${role}/send`, body);
    },
    usage: () => request(socket, 'GET', `/v1/role/${role}/usage`),
  };
}

module.exports = { remoteAccount, request };
