// The SHA-256 of each circuit file of private transactions version 2, fixed in the page's own script when it is built (OYS-932). The list
// /shielded-circuits.json that the site serves must name exactly these files, and the worker checks each downloaded file against these
// values, so a changed file on the server is refused even when the list beside it was changed too. Mainnet and Testnet use the same
// files. They are the same values as wallet/src/private/circuits.json in the OysBio Wallet (explorer/test/shielded-pins.test.mjs checks
// that). A new circuit release therefore needs a new explorer build: put the new values here and in the wallet, then build both.
// vkey: the SHA-256 of the verification key as the service names it in /info (circuits), so page and service speak of the same setup.
export const SHIELDED_PINS = Object.freeze({
  S: Object.freeze({
    vkey: '0974125d0069a1ec558d4628dd98e757405b67b0e6f76665e0961d7e04a3591e',
    wasm: Object.freeze({ file: 'S.e21201782204404e.wasm', bytes: 4913231, sha256: 'e21201782204404e0e203767d939cd09fca440fe5338c4a325920ff3b39d9190' }),
    zkey: Object.freeze({ file: 'S.e1aad980d0c14d4d.zkey', bytes: 15683004, sha256: 'e1aad980d0c14d4dcdfff5ac7956ae784764b8e5e046959c1c3789cefe2fc00c' }),
  }),
  L: Object.freeze({
    vkey: '884e2b483d60cbb103db167e54da849f5e34ee7f84ac79a103434f87e54db40d',
    wasm: Object.freeze({ file: 'L.ebb5e1ead6853a47.wasm', bytes: 5045397, sha256: 'ebb5e1ead6853a47ef2509111a397502de8322131ff07ac0d2d5db407f8ef6ea' }),
    zkey: Object.freeze({ file: 'L.b9c7b70d72f78254.zkey', bytes: 47188836, sha256: 'b9c7b70d72f78254b446f21afe9bf807a1b8b9e732f745f6ed94688d1cc26c2a' }),
  }),
});

// The keys of a new setup, in the form of SHIELDED_PINS, from the day this page is published until the old ones are not in use any more.
// The service says which of the two hold for the next step; a key that is in neither is refused.
export const SHIELDED_NEXT = null;

// every pinned SHA-256, for the worker's own check of the downloaded bytes
export const pinnedHashes = (...sets) => new Set(sets.filter(Boolean).flatMap((x) => [x.S, x.L]).flatMap((c) => [c.wasm.sha256, c.zkey.sha256]));
export const PINNED_SHA256 = pinnedHashes(SHIELDED_PINS, SHIELDED_NEXT);

// The set for a shape by the hash the service told, 'now' or 'next'; null when this page knows no such key. A service that tells none: 'now'.
export function setOf(shape, told, now = SHIELDED_PINS, next = SHIELDED_NEXT) {
  if (told === undefined || told === null || told === now[shape].vkey) return 'now';
  return next && told === next[shape].vkey ? 'next' : null;
}

// true when a manifest entry names exactly the pinned file of that circuit and part
export function pinned(shape, part, f) {
  const p = SHIELDED_PINS[shape]?.[part];
  return !!p && !!f && f.file === p.file && f.bytes === p.bytes && f.sha256 === p.sha256;
}
