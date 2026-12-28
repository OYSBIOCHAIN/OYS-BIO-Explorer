// The NFT market site (nft.oys.bio): data from the explorer API and the market transactions (OysBioNFTMarketV3:
// list, buy, cancel, withdraw). The NFT never leaves the seller's wallet until it sells; the market is approved for
// that one NFT only.
import { reactive } from 'vue';
import { encodeFunctionData, parseAbi } from 'viem';
import { api } from '../lib/api.js';
import { apiBase } from '../lib/net.js';
import { wallet, sendTransaction, waitForReceipt, walletError, network } from '../lib/wallet.js';
import { fundsMismatch, earlierMarketMismatch } from '../lib/pins.js';
import { parseNftPrice, nftPriceWarning, exactPrice, httpsLink } from '../lib/dex-guard.js';
import { num } from '../lib/dex.js';
import { nameOfToken, traitText, NAME_DATE_TRAITS } from '../lib/name-token.js';
import { namesInfo, loadNamesContract, isNamesContract } from '../lib/oys-names.js';
import { nameBuyRefusal } from './name-guard.js';

export const MKT = parseAbi([
  'function list(address collection, uint256 tokenId, uint256 price, uint64 expires)',
  'function cancel(address collection, uint256 tokenId)',
  'function buy(address collection, uint256 tokenId, uint64 id) payable', // id: the number of the listing
  'function withdraw()',
]);
const NFT = parseAbi(['function approve(address to, uint256 tokenId)']);
// listing reads the royalty of the collection and the registration of a name as well
export const GAS = { approve: 90_000n, list: 240_000n, cancel: 80_000n, buy: 360_000n, withdraw: 60_000n };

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
/** Collections of OysBio that a newer contract replaced: not shown on the home page. Their pages, the full list and the owners' NFTs stay. */
export const RETIRED = new Set(['0xc9f19f884d2c8f37139d2165dff888e6a164c026']); // OysBio Names 1.5.0 on Mainnet, carried over into 1.6.0
/** Another collection of this network has the same name: its address is then shown beside it. */
export const hasTwin = (c) => (market.collections || []).some((x) => x.name === c.name && x.address !== c.address);
/** One line of a list of events or sales: an official name as itself, any other NFT as its collection and number. */
export const eventName = (e, withCollection = true) => (isNamesContract(e.collection) && nameOfToken(e.tokenId)) || `${withCollection && e.name ? `${e.name} ` : ''}#${idText(e.tokenId)}`;
export const coin = (testnet = false) => (market.info && market.info.coin) || (testnet ? 'tOYS' : 'OYS');

/** A token ID as a label: a very long one is cut in the middle (the item page still shows it whole). */
export const idText = (id) => { const s = String(id); return s.length > 12 ? `${s.slice(0, 4)}…${s.slice(-4)}` : s; };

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
  return `${col} #${idText(x.tokenId)}`;
}

// Transactions. The market the API names must be the one built into the page for this chain; nothing is signed otherwise, neither
// a purchase nor the approval of an NFT to it.
export async function pinnedMarket(marketAddr) {
  const bad = fundsMismatch((await network()).chainId, 'nftMarket', marketAddr);
  if (bad) throw new Error(bad);
  return marketAddr;
}
// An earlier market contract, only to cancel a price or collect a payment left there: one of the pinned ones or nothing.
async function pinnedEarlier(marketAddr) {
  const bad = earlierMarketMismatch((await network()).chainId, marketAddr);
  if (bad) throw new Error(bad);
}
// me: the account the person pressed the button with; another one in the wallet is refused
async function send(to, data, value, gas, me) {
  const h = await sendTransaction({ to, data, value, gas, expect: me });
  const r = await waitForReceipt(h);
  if (!r) throw new Error('The transaction is still pending. Check it on the explorer in a moment.');
  if (r.status !== '0x1') throw new Error('The transaction failed on the chain. Nothing was bought or sold.');
  return h;
}
export function marketError(e) {
  const m = String((e && (e.shortMessage || e.message)) || e);
  if (/ListingChanged/.test(m)) return 'The seller changed this listing after the page showed it. Nothing was bought. The page has been refreshed; check the price again.';
  if (/Stale|NotListed|WrongPayment|Expired|NotApproved/.test(m)) return 'This NFT is no longer for sale at that price. The page has been refreshed.';
  if (/IsPaused/.test(m)) return 'The market is paused. Buying and listing are stopped for now; cancelling and withdrawing still work.';
  if (/NotOwner/.test(m)) return 'Only the wallet that holds this NFT can do that.';
  if (/insufficient funds/i.test(m)) return 'Your wallet does not hold enough to pay the price and the network fee.';
  return walletError(e);
}
// expect: { mintBlock, permanent } of the name as the buyer was shown it (/api/names/kind). A name is never bought without
// it, nor when the listing keeps another registration (name-guard.js); no reading at the click stands in for what the page
// showed. item.listingId is the number of the listing the page showed: the market refuses the purchase when the seller has
// replaced that listing since.
export async function buy(marketAddr, item, onStep = () => {}, expect = null) {
  const me = wallet.account; // the account at the click
  await pinnedMarket(marketAddr);
  await loadNamesContract().catch(() => {});
  const refusal = nameBuyRefusal((await network()).chainId, item, namesInfo.contract, expect);
  if (refusal) throw new Error(refusal);
  if (!/^[1-9]\d*$/.test(String(item.listingId ?? ''))) throw new Error('This listing could not be read completely, so nothing was sent. Refresh the page and try again.');
  onStep('Confirm the purchase in your wallet…');
  const data = encodeFunctionData({ abi: MKT, functionName: 'buy', args: [item.collection, BigInt(item.tokenId), BigInt(item.listingId)] });
  return send(marketAddr, data, BigInt(item.priceWei), GAS.buy, me);
}
export async function cancel(marketAddr, item, onStep = () => {}) {
  const me = wallet.account; // the account at the click
  await pinnedMarket(marketAddr);
  onStep('Confirm in your wallet to take it off sale…');
  return send(marketAddr, encodeFunctionData({ abi: MKT, functionName: 'cancel', args: [item.collection, BigInt(item.tokenId)] }), 0n, GAS.cancel, me);
}
// The price first, then the approval of this one NFT, so it can never be bought at an older price left on it.
export async function list(marketAddr, item, priceText, days, onStep = () => {}) {
  const me = wallet.account; // the account at the click
  await pinnedMarket(marketAddr);
  const price = parseNftPrice(priceText); // more than 0, at most 18 decimals, at most what the market stores
  const expires = days ? BigInt(Math.floor(Date.now() / 1000) + days * 86400) : 0n;
  onStep('Confirm the price in your wallet (1 of 2)…');
  const h = await send(marketAddr, encodeFunctionData({ abi: MKT, functionName: 'list', args: [item.collection, BigInt(item.tokenId), price, expires] }), 0n, GAS.list, me);
  const now = await api(`/market/item/${item.collection}/${item.tokenId}`);
  if (!now.listing || !now.listing.approved) {
    onStep('Allow the market to move this one NFT when it sells (2 of 2)…');
    await send(item.collection, encodeFunctionData({ abi: NFT, functionName: 'approve', args: [marketAddr, BigInt(item.tokenId)] }), 0n, GAS.approve, me);
  }
  return h;
}
export async function approveOnly(marketAddr, item, onStep = () => {}) {
  const me = wallet.account; // the account at the click
  await pinnedMarket(marketAddr);
  onStep('Allow the market to move this one NFT when it sells…');
  return send(item.collection, encodeFunctionData({ abi: NFT, functionName: 'approve', args: [marketAddr, BigInt(item.tokenId)] }), 0n, GAS.approve, me);
}
export async function withdraw(marketAddr, onStep = () => {}) {
  const me = wallet.account; // the account at the click
  await pinnedMarket(marketAddr);
  onStep('Confirm in your wallet…');
  return send(marketAddr, encodeFunctionData({ abi: MKT, functionName: 'withdraw' }), 0n, GAS.withdraw, me);
}
// what is left on an earlier market contract: cancel and withdraw work there for ever, also while it is paused
export async function cancelEarlier(marketAddr, item, onStep = () => {}) {
  const me = wallet.account; // the account at the click
  await pinnedEarlier(marketAddr);
  onStep('Confirm in your wallet…');
  return send(marketAddr, encodeFunctionData({ abi: MKT, functionName: 'cancel', args: [item.collection, BigInt(item.tokenId)] }), 0n, GAS.cancel, me);
}
export async function withdrawEarlier(marketAddr, onStep = () => {}) {
  const me = wallet.account; // the account at the click
  await pinnedEarlier(marketAddr);
  onStep('Confirm in your wallet…');
  return send(marketAddr, encodeFunctionData({ abi: MKT, functionName: 'withdraw' }), 0n, GAS.withdraw, me);
}
export const isMe = (a) => !!wallet.account && String(a || '').toLowerCase() === wallet.account;

// short "12.5" with grouping; a price that is null shows a dash
export const price = (v) => (v == null ? '—' : num(v, Number(v) >= 1000 ? 0 : Number(v) >= 1 ? 3 : 6));
export const pctOf = (a, b) => (b ? `${Math.round((a / b) * 1000) / 10}%` : '—');
