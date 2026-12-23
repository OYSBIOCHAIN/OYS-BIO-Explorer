// OysBio Names as NFTs (contract 1.3.0 and later, docs/oysbio-names.md): pure helpers shared by the explorer and the NFT
// market site (nft.oys.bio). No imports, so the tests can load this file directly (explorer/test/nft-names-20261224.test.mjs).
//
// A name's token ID is the name itself as left-aligned bytes32 (a-z and 0-9, 5 to 10 characters), so the name can be read
// from the ID alone, before or without the metadata. Anything else gives ''.
export function nameOfToken(id) {
  let h = '';
  try { h = BigInt(id).toString(16).padStart(64, '0'); } catch { return ''; }
  if (h.length !== 64) return '';
  let s = '';
  let end = false;
  for (let i = 0; i < 64; i += 2) {
    const c = parseInt(h.slice(i, i + 2), 16);
    if (!c) { end = true; continue; }
    if (end) return ''; // a byte after the end of the name: not a name's ID
    s += String.fromCharCode(c);
  }
  return /^[a-z0-9]{5,10}$/.test(s) ? s : '';
}

// The same address, any case; '' never matches.
export const sameAddress = (a, b) => !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();

// A trait's value as shown: a date trait (ERC-721 metadata display_type "date", seconds since 1970) as a day in UTC, so
// the Expiry of a name reads "23 Dec 2027" and not 1829570679. `isDate` says the trait is a date when the list it comes
// from carries no display type (the market's trait lists).
export function traitText(t, isDate = false) {
  if (!t) return '';
  const v = t.value;
  if ((t.display === 'date' || isDate) && /^\d{1,12}$/.test(String(v))) {
    return new Date(Number(v) * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  }
  return v == null ? '' : String(v);
}

// The traits of the official names collection that are dates (the contract's tokenURI: Expiry, display_type "date";
// a bought name's Expiry is "Never").
export const NAME_DATE_TRAITS = new Set(['Expiry']);

// The token ID of a name (the reverse of nameOfToken), as a decimal string; '' for text that is not a name.
export function tokenOfName(name) {
  const s = String(name || '').trim().toLowerCase();
  if (!/^[a-z0-9]{5,10}$/.test(s)) return '';
  let h = '';
  for (const ch of s) h += ch.charCodeAt(0).toString(16).padStart(2, '0');
  return BigInt('0x' + h.padEnd(64, '0')).toString();
}
