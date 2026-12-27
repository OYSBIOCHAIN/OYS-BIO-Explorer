// Payment requests of app.oys.bio/pay: EIP-681 links in the coin of the network, ethereum:<to>@<chainId>?value=<wei>, the form that
// Pay in OysBio Wallet and other wallets read. Everything is made in the browser; nothing is sent anywhere.
import { getAddress, isAddress } from 'viem';

const WEI = 10n ** 18n;
export const MAX_WEI = 100_000_000n * WEI; // the whole supply: a request above it can never be paid

/** The receiver as typed: { address } with its checksum, or { error }. */
export function receiver(text) {
  const t = String(text || '').trim();
  if (!t) return { error: '' };
  // a mixed-case address with a wrong checksum is a typing mistake
  if (!/^0x[0-9a-fA-F]{40}$/.test(t)) return { error: 'An address starts with 0x and has 42 characters.' };
  if (!isAddress(t, { strict: t !== t.toLowerCase() })) return { error: 'This address has a typing mistake. Copy it again.' };
  if (/^0x0{40}$/i.test(t)) return { error: 'Nobody holds this address.' };
  return { address: getAddress(t) };
}

/** An amount as typed, for example 2.5: { wei } or { error }. A comma is refused, because it means different things. */
export function amount(text) {
  const t = String(text || '').trim();
  if (!t) return { error: '' };
  if (t.includes(',')) return { error: 'Use a point for decimals and no commas, for example 1250.5' };
  const m = /^(\d{1,12})(?:\.(\d{0,18}))?$/.exec(t);
  if (!m) return { error: /^\d*\.\d{19,}$/.test(t) ? 'At most 18 decimals.' : 'Enter a number, for example 2.5' };
  const wei = BigInt(m[1]) * WEI + BigInt((m[2] || '').padEnd(18, '0') || '0');
  if (wei === 0n) return { error: 'Enter an amount above zero.' };
  if (wei > MAX_WEI) return { error: 'This is more than the whole supply.' };
  return { wei };
}

/** The amount as plain text, without trailing zeros. */
export function plain(wei) {
  const f = (wei % WEI).toString().padStart(18, '0').replace(/0+$/, '');
  return (wei / WEI).toString() + (f ? '.' + f : '');
}

export function coinRequest(to, chainId, wei) {
  const id = Number(chainId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Unknown network');
  if (typeof wei !== 'bigint' || wei <= 0n || wei > MAX_WEI) throw new Error('Amount out of range');
  return `ethereum:${getAddress(to)}@${id}?value=${wei}`;
}
