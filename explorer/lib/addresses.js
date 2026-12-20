'use strict';
// Addresses somebody typed or pasted, as the place money goes to (audit of 21 December 2026). Most kinds carry a checksum: one
// with a typing error must be refused, because what is sent there is lost.
const crypto = require('node:crypto');
const { isAddress } = require('viem');

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
/** The bytes of a base58 text of at most 64 characters, or null. */
function base58(text) {
  if (typeof text !== 'string' || !text || text.length > 64) return null;
  let n = 0n;
  for (const c of text) {
    const i = ALPHABET.indexOf(c);
    if (i < 0) return null;
    n = n * 58n + BigInt(i);
  }
  const h = n === 0n ? '' : n.toString(16);
  const zeros = text.length - text.replace(/^1+/, '').length;
  return Buffer.concat([Buffer.alloc(zeros), Buffer.from(h.length % 2 ? '0' + h : h, 'hex')]);
}
const sha = (b) => crypto.createHash('sha256').update(b).digest();

/** evm: an address of an EVM chain; otherwise TRON or Dogecoin (a checksum of four bytes) or Solana (a key of 32 bytes). */
function soundAddress(a, evm) {
  if (evm) return isAddress(String(a || ''));
  const b = base58(a);
  if (!b) return false;
  if (b.length === 25) return sha(sha(b.subarray(0, 21))).subarray(0, 4).equals(b.subarray(21));
  return b.length === 32;
}

/** Tokens OysBio has checked, of a network's registry: the wrapped coin, the stand-ins of the Testnet, and the list of the DEX. */
function listedTokens(registry) {
  const r = registry || {};
  const s = r.swap || {};
  return [...new Set([s.woys, ...(Array.isArray(s.listed) ? s.listed : []), ...Object.values(r.testTokens || {}).map((t) => t && t.address)].filter(Boolean).map((a) => String(a).toLowerCase()))];
}

module.exports = { soundAddress, base58, listedTokens };
