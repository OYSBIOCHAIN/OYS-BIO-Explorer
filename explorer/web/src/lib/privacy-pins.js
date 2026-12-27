// The SHA-256 of each circuit file of the privacy pool (Private.vue at /private on the Mainnet and /private/pool, Privacy.vue on the
// Testnet), fixed in the page's own script when it is built, as shielded-pins.js does for private transactions version 2 (OYS-932).
// The list /privacy-circuits.json that the site serves must name exactly these files, and the worker checks every downloaded file
// (proving files and verification keys) against these values, so a file changed on the server is refused even when the list beside it
// was changed too (continuous audit 25 Dec 2026, J1). They are the values of explorer/web/public/privacy-circuits.json and of the files
// under explorer/web/public/vendor/privacy/ (explorer/test/privacy-pins.test.mjs checks both). New circuit files need a new explorer build.
export const PRIVACY_PINS = Object.freeze({
  withdraw: Object.freeze({
    wasm: Object.freeze({ file: 'withdraw-36cda22791def3d5.wasm', bytes: 2607967, sha256: '36cda22791def3d520a55c0fc808369cd5849532a75fab65686e666ed3d55c10' }),
    zkey: Object.freeze({ file: 'withdraw-2a893b42174c8135.zkey', bytes: 17793015, sha256: '2a893b42174c813566e5c40c715a8b90cd49fc4ecf384e3a6024158c3d6de677' }),
    vkey: Object.freeze({ file: 'withdraw-vkey-666bd0983b20c161.json', bytes: 4208, sha256: '666bd0983b20c1611543b04f7712e067fbe8cad69f07ada8a310837ff398d21e' }),
  }),
  commitment: Object.freeze({
    wasm: Object.freeze({ file: 'commitment-254d2130607182fd.wasm', bytes: 2380442, sha256: '254d2130607182fd6fd1aee67971526b13cfe178c88e360da96dce92663828d8' }),
    zkey: Object.freeze({ file: 'commitment-494ae92d64098fda.zkey', bytes: 901233, sha256: '494ae92d64098fda2a5649690ddc5821fcd7449ca5fe8ef99ee7447544d7e1f3' }),
    vkey: Object.freeze({ file: 'commitment-vkey-7d48b4eb3dedc12f.json', bytes: 3477, sha256: '7d48b4eb3dedc12fb774348287b587f0c18c3c7254cd60e9cf0f8b3636a570d8' }),
  }),
});

export const KINDS = Object.freeze(['withdraw', 'commitment']);
export const PARTS = Object.freeze(['wasm', 'zkey', 'vkey']);

// every pinned SHA-256, for the worker's own check of the downloaded bytes
export const PINNED_SHA256 = new Set(Object.values(PRIVACY_PINS).flatMap((c) => PARTS.map((p) => c[p].sha256)));

// true when a list entry names exactly the pinned file of that circuit and part
export function pinned(kind, part, f) {
  const p = Object.prototype.hasOwnProperty.call(PRIVACY_PINS, kind) ? PRIVACY_PINS[kind][part] : null;
  return !!p && !!f && f.file === p.file && f.bytes === p.bytes && f.sha256 === p.sha256;
}
