// Whether a listed OysBio name may be bought (OYS-1172; internal review round 6, NEW-services-01). The market (version 3) keeps
// with each listing the block in which the name was registered and refuses the purchase when the name was released and
// registered again. This page also checks, before it sends anything, that the listing is for the registration (mintBlock) the
// buyer was shown. The Names contract is pinned as well, so a name is recognised when /api/names does not answer.
// Pure (no wallet, no fetch), so the tests run it as it is.

// the OysBio Names contract (1.6.0) of each network; explorer/test/services-r6-20261224.test.mjs compares them with
// chain/<network>/contracts.json (OysBioNames)
export const NAMES_PINS = {
  69797: '0xa459cb73a9b8d8d8201b989647585eea740c9245',
  69798: '0x6983f4c0054bb241ff9fa9460a9633c3bbad5bfd',
};

const lc = (v) => String(v || '').toLowerCase();
const ADDR = /^0x[0-9a-f]{40}$/;

/**
 * chainId: the page's network; item: the listing ({ collection, registration }); servedNames: the Names contract /api/names
 * gave ('' when unknown); expect: { mintBlock } of the name as the buyer was shown it, or null.
 * -> '' when the purchase may be sent (also for every NFT that is not a name), otherwise the reason why nothing is sent.
 */
export function nameBuyRefusal(chainId, item, servedNames, expect, names = NAMES_PINS) {
  const c = lc(item && item.collection);
  const pinned = names[Number(chainId)] || '';
  const served = ADDR.test(lc(servedNames)) ? lc(servedNames) : '';
  if (!((pinned && c === pinned) || (served && c === served))) return '';
  if (pinned && served && served !== pinned) return 'The server names another OysBio Names contract than this page knows. Nothing was sent.';
  if (!expect || expect.mintBlock == null) return 'Open this name again: its kind was not shown, so nothing was sent.';
  const kept = Number(item.registration);
  if (!(kept > 0) || kept !== Number(expect.mintBlock)) return 'This name was registered again after it was put up for sale, so this listing cannot be bought. Nothing was sent.';
  return '';
}
