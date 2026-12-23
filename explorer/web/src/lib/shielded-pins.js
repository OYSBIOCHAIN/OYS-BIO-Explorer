// The SHA-256 of each circuit file of private transactions version 2, fixed in the page's own script when it is built (OYS-932). The list
// /shielded-circuits.json that the site serves must name exactly these files, and the worker checks each downloaded file against these
// values, so a changed file on the server is refused even when the list beside it was changed too. Mainnet and Testnet use the same
// files. They are the same values as wallet/src/private/circuits.json in the OysBio Wallet (explorer/test/shielded-pins.test.mjs checks
// that). A new circuit release therefore needs a new explorer build: put the new values here and in the wallet, then build both.
export const SHIELDED_PINS = Object.freeze({
  S: Object.freeze({
    wasm: Object.freeze({ file: 'S.e21201782204404e.wasm', bytes: 4913231, sha256: 'e21201782204404e0e203767d939cd09fca440fe5338c4a325920ff3b39d9190' }),
    zkey: Object.freeze({ file: 'S.e1aad980d0c14d4d.zkey', bytes: 15683004, sha256: 'e1aad980d0c14d4dcdfff5ac7956ae784764b8e5e046959c1c3789cefe2fc00c' }),
  }),
  L: Object.freeze({
    wasm: Object.freeze({ file: 'L.ebb5e1ead6853a47.wasm', bytes: 5045397, sha256: 'ebb5e1ead6853a47ef2509111a397502de8322131ff07ac0d2d5db407f8ef6ea' }),
    zkey: Object.freeze({ file: 'L.b9c7b70d72f78254.zkey', bytes: 47188836, sha256: 'b9c7b70d72f78254b446f21afe9bf807a1b8b9e732f745f6ed94688d1cc26c2a' }),
  }),
});

// every pinned SHA-256, for the worker's own check of the downloaded bytes
export const PINNED_SHA256 = new Set(Object.values(SHIELDED_PINS).flatMap((c) => [c.wasm.sha256, c.zkey.sha256]));

// true when a manifest entry names exactly the pinned file of that circuit and part
export function pinned(shape, part, f) {
  const p = SHIELDED_PINS[shape]?.[part];
  return !!p && !!f && f.file === p.file && f.bytes === p.bytes && f.sha256 === p.sha256;
}
