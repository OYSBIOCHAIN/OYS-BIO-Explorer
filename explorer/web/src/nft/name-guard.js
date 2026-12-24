// Which way a listed NFT is bought (OYS-1172; internal review round 6, NEW-services-01). An OysBio name is bought through the
// name buy guard, which hands the name on only when its registration (mintBlock) and kind are the ones the buyer was shown. The
// page used to decide "is this a name?" and "which guard?" only from /api/names: when that answer failed or left the guard out,
// a name was bought straight from the market, without the guard, although the guard of both networks is pinned and live. Here
// the Names contract is pinned as well, and a name on a network with a pinned guard is bought through that guard or not at all.
// Pure (no wallet, no fetch), so the tests run it as it is.
import { FUNDS, fundsMismatch } from '../lib/pins.js';

// the OysBio Names contract (1.6.0) of each network; explorer/test/services-r6-20261224.test.mjs compares them with
// chain/<network>/contracts.json (OysBioNames, and the `names` of OysBioNameBuyGuard)
export const NAMES_PINS = {
  69797: '0xa459cb73a9b8d8d8201b989647585eea740c9245',
  69798: '0x6983f4c0054bb241ff9fa9460a9633c3bbad5bfd',
};

const lc = (v) => String(v || '').toLowerCase();
const ADDR = /^0x[0-9a-f]{40}$/;

/**
 * chainId: the page's network; collection: the NFT contract of the listing; served: what /api/names said ({ contract, buyGuard,
 * buyGuardMarket }, '' where unknown or when the answer failed); market: the pinned market the purchase goes to.
 * -> { guard: address } buy through the guard; { guard: null } buy from the market (not a name, or a network without a guard);
 *    { refuse: reason } send nothing.
 */
export function nameBuyPlan(chainId, collection, served = {}, market = '', funds = FUNDS, names = NAMES_PINS) {
  const s = served || {};
  const c = lc(collection);
  const pinnedNames = names[Number(chainId)] || '';
  const servedNames = ADDR.test(lc(s.contract)) ? lc(s.contract) : '';
  const isName = (!!pinnedNames && c === pinnedNames) || (!!servedNames && c === servedNames);
  if (!isName) return { guard: null };
  if (pinnedNames && servedNames && servedNames !== pinnedNames) return { refuse: 'The server names another OysBio Names contract than this page knows. Nothing was sent.' };
  const sec = funds && funds[Number(chainId)];
  const pin = sec && typeof sec.nameBuyGuard === 'string' ? sec.nameBuyGuard : '';
  if (!pin) return s.buyGuard ? { refuse: 'The server named a name buy guard that this page does not know. Nothing was sent.' } : { guard: null };
  if (!s.buyGuard) return { refuse: 'The name buy guard of this network could not be confirmed right now, so this name is not bought without it. Nothing was sent; try again in a minute.' };
  const bad = fundsMismatch(chainId, 'nameBuyGuard', s.buyGuard, funds);
  if (bad) return { refuse: bad };
  if (lc(s.buyGuardMarket) !== lc(market)) return { refuse: 'The server named a name buy guard for another market. Nothing was sent.' };
  return { guard: pin };
}
