// The NFT market site (nft.oys.bio): data from the explorer API and the market transactions (OysBioNFTMarketV2:
// list, buy, cancel, withdraw). The NFT never leaves the seller's wallet until it sells; the market is approved for
// that one NFT only.
import { reactive } from 'vue';
import { encodeFunctionData, parseAbi } from 'viem';
import { api } from '../lib/api.js';
import { apiBase } from '../lib/net.js';
import { wallet, sendTransaction, waitForReceipt, walletError, network } from '../lib/wallet.js';
import { fundsMismatch } from '../lib/pins.js';
import { parseNftPrice, nftPriceWarning, exactPrice, httpsLink } from '../lib/dex-guard.js';
import { num } from '../lib/dex.js';
import { nameOfToken, traitText, NAME_DATE_TRAITS } from '../lib/name-token.js';
import { namesInfo, loadNamesContract, isNamesContract } from '../lib/oys-names.js';

export const MKT = parseAbi([
  'function list(address collection, uint256 tokenId, uint256 price, uint64 expires)',
  'function cancel(address collection, uint256 tokenId)',
  'function buy(address collection, uint256 tokenId) payable',
  'function withdraw()',
]);
const NFT = parseAbi(['function approve(address to, uint256 tokenId)']);
// OYS-1172 (round 5): the name buy guard buys a listed name and hands it on only if its mintBlock is the one the buyer saw
export const GUARD = parseAbi(['function buy(uint256 tokenId, uint64 expectMintBlock, bool expectPermanent) payable']);
// listing reads the royalty of the collection as well (version 2); a guarded purchase adds the checks and a second transfer
const GAS = { approve: 90_000n, list: 220_000n, cancel: 80_000n, buy: 320_000n, guardBuy: 480_000n, withdraw: 60_000n };

// pictures as files (cached by the browser); the collection's own picture is "collection"
export const img = (c, id) => `${apiBase()}/nft-image/${c}/${id}`;
export const colImg = (c) => `${apiBase()}/nft-image/${c}/collection`;
// a collection's face in lists: its own picture when the server knows it has one, else its first or cheapest item
export const avatar = (c) => (c.logo ? colImg(c.address) : c.cover != null ? img(c.address, c.cover) : '');
export const key = (c, id) => `${c}:${id}`;
export { num, nftPriceWarning, exactPrice, httpsLink };
// OysBio Names: the names contract of this network comes from its own /api/names (Mainnet and Testnet each their own)
export { nameOfToken, namesInfo, loadNamesContract, isNamesContract };
// a trait as shown; the date traits of the official names collection (Expiry) as a day, also where the list carries no
// display type
export const traitShown = (collection, t) => traitText(t, isNamesContract(collection) && NAME_DATE_TRAITS.has(t && t.type));

// what the site has read once and every page may use: the collections (name, verified, floor) and the market
export const market = reactive({ collections: null, info: null, loading: false, error: '' });
let loading = null;
export function loadCollections(force = false) {
  if (market.collections && !force) return Promise.resolve(market.collections);
  if (!loading) {
    loading = api('/market/collections').then((j) => {
      market.info = j;
      market.collections = j.collections || [];
      market.error = '';
      return market.collections;
    }).catch((e) => {
      market.error = e.message;
      return market.collections || [];
    }).finally(() => { loading = null; });
  }
  return loading;
}
export const collectionOf = (a) => (market.collections || []).find((c) => c.address === String(a || '').toLowerCase()) || null;
export const coin = () => (market.info && market.info.coin) || 'OYS';

// An item's own name, else its collection's name and number. Lists from /market carry the collection's name in `name`
// and the item's in `itemName`; a collection's item list carries the item's in `name`.
export function itemName(x, colName) {
  if (!x) return 'NFT';
  const own = 'itemName' in x ? x.itemName : x.name;
  if (own) return own;
  // a name of the official names collection is its token ID, so it shows before the metadata has been read
  const n = isNamesContract(x.collection) ? nameOfToken(x.tokenId) : '';
  if (n) return n;
  const col = colName || ('itemName' in x ? x.name : null) || (collectionOf(x.collection) || {}).name || 'NFT';
  return `${col} #${x.tokenId}`;
}

// ---- transactions ----
// The market the API names must be the one built into the page for this chain (DN1); nothing is signed otherwise,
// neither a purchase nor the approval of an NFT to it.
export async function pinnedMarket(marketAddr) {
  const bad = fundsMismatch((await network()).chainId, 'nftMarket', marketAddr);
  if (bad) throw new Error(bad);
  return marketAddr;
}
async function send(to, data, value, gas) {
  const h = await sendTransaction({ to, data, value, gas });
  const r = await waitForReceipt(h);
  if (!r) throw new Error('The transaction is still pending. Check it on the explorer in a moment.');
  if (r.status !== '0x1') throw new Error('The transaction failed on the chain. Nothing was bought or sold.');
  return h;
}
export function marketError(e) {
  const m = String((e && (e.shortMessage || e.message)) || e);
  if (/NameChanged/.test(m)) return 'This name was released and registered again, or is no longer permanent, since the page showed it. Nothing was bought.';
  if (/Stale|NotListed|WrongPayment|Expired|NotApproved/.test(m)) return 'This NFT is no longer for sale at that price. The page has been refreshed.';
  if (/IsPaused/.test(m)) return 'The market is paused. Buying and listing are stopped for now; cancelling and withdrawing still work.';
  if (/NotOwner/.test(m)) return 'Only the wallet that holds this NFT can do that.';
  if (/insufficient funds/i.test(m)) return 'Your wallet does not hold enough to pay the price and the network fee.';
  return walletError(e);
}
// The name buy guard the server names for this network's names and market, if it is the pinned one; null when the network
// has none yet (the name is then bought from the market directly, as before). Any other guard is refused.
export async function pinnedNameGuard(marketAddr) {
  await loadNamesContract();
  const g = namesInfo.buyGuard;
  if (!g) return null;
  const bad = fundsMismatch((await network()).chainId, 'nameBuyGuard', g);
  if (bad) throw new Error(bad);
  if (namesInfo.buyGuardMarket !== String(marketAddr || '').toLowerCase()) throw new Error('The server named a name buy guard for another market. Nothing was sent.');
  return g;
}
// expect: { mintBlock, permanent } of the name as the buyer was shown it (/api/names/kind); read here when not given
export async function buy(marketAddr, item, onStep = () => {}, expect = null) {
  await pinnedMarket(marketAddr);
  await loadNamesContract().catch(() => {});
  const guard = isNamesContract(item.collection) ? await pinnedNameGuard(marketAddr) : null;
  if (guard) {
    let e = expect;
    if (!e || e.mintBlock == null) {
      const name = nameOfToken(item.tokenId);
      const k = name ? await api(`/names/kind?name=${encodeURIComponent(name)}`).catch(() => null) : null;
      if (!k || !k.held || k.mintBlock == null) throw new Error('This name could not be checked right now, or it is not held any more. Nothing was sent.');
      e = { mintBlock: k.mintBlock, permanent: !!k.permanent };
    }
    onStep('Confirm the purchase in your wallet…');
    const data = encodeFunctionData({ abi: GUARD, functionName: 'buy', args: [BigInt(item.tokenId), BigInt(e.mintBlock), !!e.permanent] });
    return send(guard, data, BigInt(item.priceWei), GAS.guardBuy);
  }
  onStep('Confirm the purchase in your wallet…');
  const data = encodeFunctionData({ abi: MKT, functionName: 'buy', args: [item.collection, BigInt(item.tokenId)] });
  const h = await send(marketAddr, data, BigInt(item.priceWei), GAS.buy);
  return h;
}
export async function cancel(marketAddr, item, onStep = () => {}) {
  await pinnedMarket(marketAddr);
  onStep('Confirm in your wallet to take it off sale…');
  return send(marketAddr, encodeFunctionData({ abi: MKT, functionName: 'cancel', args: [item.collection, BigInt(item.tokenId)] }), 0n, GAS.cancel);
}
// The price first, then the approval of this one NFT, so it can never be bought at an older price left on it.
export async function list(marketAddr, item, priceText, days, onStep = () => {}) {
  await pinnedMarket(marketAddr);
  const price = parseNftPrice(priceText); // more than 0, at most 18 decimals, at most what the market stores (DN11)
  const expires = days ? BigInt(Math.floor(Date.now() / 1000) + days * 86400) : 0n;
  onStep('Confirm the price in your wallet (1 of 2)…');
  const h = await send(marketAddr, encodeFunctionData({ abi: MKT, functionName: 'list', args: [item.collection, BigInt(item.tokenId), price, expires] }), 0n, GAS.list);
  const now = await api(`/market/item/${item.collection}/${item.tokenId}`);
  if (!now.listing || !now.listing.approved) {
    onStep('Allow the market to move this one NFT when it sells (2 of 2)…');
    await send(item.collection, encodeFunctionData({ abi: NFT, functionName: 'approve', args: [marketAddr, BigInt(item.tokenId)] }), 0n, GAS.approve);
  }
  return h;
}
export async function approveOnly(marketAddr, item, onStep = () => {}) {
  await pinnedMarket(marketAddr);
  onStep('Allow the market to move this one NFT when it sells…');
  return send(item.collection, encodeFunctionData({ abi: NFT, functionName: 'approve', args: [marketAddr, BigInt(item.tokenId)] }), 0n, GAS.approve);
}
export async function withdraw(marketAddr, onStep = () => {}) {
  await pinnedMarket(marketAddr);
  onStep('Confirm in your wallet…');
  return send(marketAddr, encodeFunctionData({ abi: MKT, functionName: 'withdraw' }), 0n, GAS.withdraw);
}
export const isMe = (a) => !!wallet.account && String(a || '').toLowerCase() === wallet.account;

// short "12.5" with grouping; a price that is null shows a dash
export const price = (v) => (v == null ? '—' : num(v, Number(v) >= 1000 ? 0 : Number(v) >= 1 ? 3 : 6));
export const pctOf = (a, b) => (b ? `${Math.round((a / b) * 1000) / 10}%` : '—');
