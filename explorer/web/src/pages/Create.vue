<script setup>
// OysBio Studio: make a token, a meme coin, an NFT collection or a token lock without writing code, and add
// NFTs to a collection: one at a time, a whole set from a JSON file (for example 115 at once), or by number
// from an IPFS folder. Each contract is one of three fixed templates (contracts/src/studio), deployed from
// the visitor's own wallet; the explorer verifies it automatically because its creation code is a template's.
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { encodeDeployData, encodeFunctionData, decodeFunctionResult, parseUnits, formatUnits, isAddress, getAddress } from 'viem';
import Icon from '../components/Icon.vue';
import { PageHead } from '../components/Ui.js';
import { api, post } from '../lib/api.js';
import { wallet, sendTransaction, waitForReceipt, walletError, rpcCall, ensureChain } from '../lib/wallet.js';
import { mustSucceed } from '../lib/tx-outcome.js';
import { isTestnet, sym, copy, toast, chainName } from '../lib/store.js';
import { explorerHref } from '../lib/net.js';
import { short, group, avatarStyle } from '../lib/format.js';
import T from '../lib/studio-templates.json';

const ERC20 = [
  { type: 'function', name: 'symbol', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
  { type: 'function', name: 'decimals', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint8' }] },
  { type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ type: 'address' }], outputs: [{ type: 'uint256' }] },
  { type: 'function', name: 'transfer', stateMutability: 'nonpayable', inputs: [{ type: 'address' }, { type: 'uint256' }], outputs: [{ type: 'bool' }] },
];
const NFT = T.templates.nft.abi;
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
// One mintBatch stays well under the 30M block gas limit: about 24 KB of metadata and at most 100 NFTs.
const BATCH_BYTES = 24000;
const BATCH_COUNT = 100;
const bytesOf = (s) => new TextEncoder().encode(s).length; // the chain stores UTF-8: up to three bytes for one character

const KINDS = [
  { key: 'token', icon: 'coins', title: 'Token', std: 'ERC-20', text: 'Your own coin: a name, a symbol and a supply. Fixed, or mint more later up to a cap.' },
  { key: 'meme', icon: 'flame', title: 'Meme coin', std: 'ERC-20, fixed', text: 'A big fixed supply, all of it to you, and ownership given up so nobody can ever mint more.' },
  { key: 'nft', icon: 'cube', title: 'NFT collection', std: 'ERC-721', text: 'A collection with its own picture and story. NFT data lives on the chain or in an IPFS folder.' },
  { key: 'mint', icon: 'pen', title: 'Add NFTs', std: 'One or a whole set', text: 'Mint one NFT, a set from a JSON file (115 at once is fine), or a numbered folder.' },
  { key: 'lock', icon: 'hourglass', title: 'Token lock', std: 'Vesting', text: 'Lock coins or a token for someone until a date, or release them bit by bit.' },
];
const FORM = { token: 'Token details', meme: 'Meme coin details', nft: 'Collection details', mint: 'The NFTs to add', lock: 'Lock details' };
const EXAMPLE = [
  { name: 'Reef #1', description: 'The first reef of the collection.', image: '1.png', attributes: [{ trait_type: 'Color', value: 'Teal' }, { trait_type: 'Rarity', value: 'Rare' }] },
  { name: 'Reef #2', description: 'A picture already on IPFS.', image: 'ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi/2.png', attributes: [{ trait_type: 'Color', value: 'Lime' }] },
  { name: 'Reef #3', description: 'A picture on the web.', image: 'https://example.org/reef/3.png', attributes: [{ trait_type: 'Color', value: 'Green' }, { trait_type: 'Level', value: 3, display_type: 'number' }] },
];

const S = computed(() => sym());
const acct = computed(() => wallet.account);
const kind = ref('token');
const busy = ref(false);
const step = ref('');
const msg = ref('');
const result = ref(null);
const mine = ref([]);
const details = reactive({});

const today = () => new Date().toISOString().slice(0, 10);
const plusDays = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
const tk = reactive({ name: '', symbol: '', supply: '1000000', mode: 'fixed', max: '', decimals: 18, image: '', desc: '' });
const mm = reactive({ name: '', symbol: '', supply: '1000000000000', renounce: true, image: '', desc: '' });
const nf = reactive({ name: '', symbol: '', limited: false, max: '1000', royalty: '5', desc: '', image: '', where: 'here', base: '' });
const mt = reactive({
  collection: '', info: null, mode: 'one', to: '',
  name: '', description: '', imgSource: 'upload', image: '', link: '', traits: [{ type: '', value: '' }],
  items: [], files: {}, fileError: '', count: '115',
});
const lk = reactive({ asset: 'coin', token: '', tokenInfo: null, amount: '', beneficiary: '', mode: 'date', unlock: plusDays(365), start: today(), end: plusDays(730), cliff: '' });

const reservedName = (n) => /oys\s*(bio|dollar)|\bghai\b/i.test(n) || reservedSymbol(n);
const reservedSymbol = (s) => /^(t|w)?(oys|oysd|ghai)$/i.test(s.trim());
// Well-known coins and stablecoins: on mainnet a Studio token with these names would be an unbacked copy
// that could fool people. Test networks may use them.
const KNOWN = /^(w|t)?(usdc|usdt|usde|dai|fdusd|tusd|pyusd|busd|eth|steth|btc|wbtc|bnb|sol|xrp|ada|doge|trx|ton|avax|matic|pol|dot|link|shib|uni|arb|op|ltc|bch|xlm|near|apt|sui)(\.e)?$/i;
const KNOWN_NAMES = /\b(tether|usd\s*coin|circle|ethereum|bitcoin|binance|solana|ripple|cardano|dogecoin|tron|toncoin|avalanche|polygon|chainlink)\b/i;
// "1,000,000" is a million; "1,5" means two different amounts to different people, so it is not read at all
const num = (v) => {
  const t = String(v ?? '').replace(/[\s_]/g, '');
  const s = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t) ? t.replace(/,/g, '') : t;
  return /^\d+(\.\d+)?$/.test(s) ? s : '';
};
// more digits after the dot than the token has would be rounded when the amount goes into the transaction, so a lock or a supply
// would differ from what was typed: such an amount is refused instead
const tooFine = (v, d) => (num(v).split('.')[1] || '').length > d;
const unitsOf = (v, d) => parseUnits(num(v) || '0', d);
const digitsText = (d) => (d ? `at most ${d} digits after the dot` : 'no digits after the dot');
const fmt = (v, d = 4) => Number(v).toLocaleString('en-US', { maximumFractionDigits: d });
const utcSeconds = (d) => Math.floor(Date.parse(d + 'T00:00:00Z') / 1000);
const dateOf = (s) => new Date(s * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const isLink = (s) => /^(https:\/\/|ipfs:\/\/|ar:\/\/|data:)/i.test(String(s || '').trim());
const baseOk = (s) => /^(https:\/\/|ipfs:\/\/|ar:\/\/)\S+\/$/.test(String(s || '').trim());
// Metadata JSON stored on the chain as a data: URI (only % and # need escaping for a data URI body).
const dataJson = (obj) => 'data:application/json;charset=utf-8,' + JSON.stringify(obj).replace(/%/g, '%25').replace(/#/g, '%23');

// ---- pictures: shrunk to about 12 KB so they can live on the chain ----
async function shrink(file, limit = 12000) {
  const bmp = await createImageBitmap(file);
  let side = 420;
  let quality = 0.82;
  let out = '';
  for (let i = 0; i < 12; i++) {
    const scale = Math.min(1, side / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * scale));
    c.height = Math.max(1, Math.round(bmp.height * scale));
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    out = c.toDataURL('image/webp', quality);
    if (!out.startsWith('data:image/webp')) out = c.toDataURL('image/jpeg', quality);
    if (out.length <= limit) return out;
    if (quality > 0.5) quality -= 0.12;
    else side = Math.round(side * 0.8);
  }
  if (out.length > limit * 1.4) throw new Error(`${file.name} stays too large. Use a simpler picture or a link.`);
  return out;
}
async function pickPicture(e, set, limit = 12000) {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  msg.value = '';
  try {
    set(await shrink(file, limit));
  } catch (err) {
    set('');
    msg.value = err.message || 'The picture could not be read.';
  }
}

// ---- reading contracts through the explorer ----
async function call(address, abi, functionName, args = []) {
  const r = await post('/call', { to: address, data: encodeFunctionData({ abi, functionName, args }) });
  if (r.error || !r.result || r.result === '0x') throw new Error(r.error || 'no answer');
  return decodeFunctionResult({ abi, functionName, data: r.result });
}
async function readToken(address) {
  const [symbol, decimals] = await Promise.all([call(address, ERC20, 'symbol'), call(address, ERC20, 'decimals')]);
  const balance = acct.value ? await call(address, ERC20, 'balanceOf', [acct.value]).catch(() => null) : null;
  return { address: getAddress(address), symbol, decimals: Number(decimals), balance };
}
async function readCollection(address) {
  const [owner, minted, max] = await Promise.all([call(address, NFT, 'owner'), call(address, NFT, 'totalMinted'), call(address, NFT, 'maxSupply')]);
  // The first template version (testnet) has no batch minting and no base URI.
  const base = await call(address, NFT, 'baseURI').catch(() => null);
  return { owner: owner.toLowerCase(), minted: Number(minted), max: Number(max), base, batch: base !== null };
}
watch(() => lk.token, async (a) => {
  lk.tokenInfo = null;
  if (isAddress(a || '')) {
    const info = await readToken(a).catch(() => null);
    // a late answer for an earlier address is dropped
    if (lk.token === a) lk.tokenInfo = info;
  }
});
watch(() => mt.collection, async (a) => {
  mt.info = null;
  if (isAddress(a || '')) {
    const info = await readCollection(a).catch(() => null);
    if (mt.collection === a) mt.info = info;
  }
  if (mt.info && !mt.info.batch && mt.mode !== 'one') mt.mode = 'one';
});

// ---- a set of NFTs from JSON ----
const baseName = (s) => String(s || '').split(/[\\/]/).pop().toLowerCase();
const orderOf = (name) => {
  const m = String(name).match(/(\d+)(?!.*\d)/);
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
};
function normalize(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const item = { name: String(o.name ?? '').trim(), description: String(o.description ?? '').trim(), image: String(o.image ?? o.image_url ?? '').trim() };
  if (Array.isArray(o.attributes)) item.attributes = o.attributes.filter((a) => a && typeof a === 'object').map((a) => ({ ...(a.display_type ? { display_type: String(a.display_type) } : {}), trait_type: String(a.trait_type ?? a.type ?? ''), value: a.value }));
  if (o.external_url) item.external_url = String(o.external_url);
  if (o.animation_url) item.animation_url = String(o.animation_url);
  return item;
}
async function onJson(e) {
  const files = [...(e.target.files || [])];
  e.target.value = '';
  mt.fileError = '';
  const out = [];
  try {
    const parsed = await Promise.all(files.map(async (f) => ({ f, j: JSON.parse(await f.text()) })));
    parsed.sort((a, b) => orderOf(a.f.name) - orderOf(b.f.name));
    for (const { f, j } of parsed) {
      const list = Array.isArray(j) ? j : Array.isArray(j.items) ? j.items : Array.isArray(j.nfts) ? j.nfts : [j];
      for (const o of list) {
        const n = normalize(o);
        if (!n) throw new Error(`${f.name}: every entry must be an object with at least a name.`);
        out.push(n);
      }
    }
    if (!out.length) throw new Error('The file holds no NFTs.');
    if (out.some((x) => !x.name)) throw new Error('Every NFT needs a "name".');
    mt.items = out;
  } catch (err) {
    mt.items = [];
    mt.fileError = err instanceof SyntaxError ? `That is not valid JSON: ${err.message}` : err.message;
  }
}
function onImages(e) {
  const files = [...(e.target.files || [])];
  e.target.value = '';
  const map = { ...mt.files };
  for (const f of files) map[baseName(f.name)] = f;
  mt.files = map;
}
const itemPicture = (it) => (isLink(it.image) ? 'link' : it.image && mt.files[baseName(it.image)] ? 'upload' : it.image ? 'missing' : 'none');
const setStats = computed(() => {
  const s = { total: mt.items.length, link: 0, upload: 0, missing: 0, none: 0 };
  for (const it of mt.items) s[itemPicture(it)]++;
  return s;
});
const estBatches = computed(() => {
  if (!mt.items.length) return 0;
  let n = 0;
  let bytes = 0;
  let count = 0;
  for (const it of mt.items) {
    const size = bytesOf(JSON.stringify(it)) + (itemPicture(it) === 'upload' ? 12000 : 0);
    if (count && (bytes + size > BATCH_BYTES || count >= BATCH_COUNT)) {
      n++;
      bytes = 0;
      count = 0;
    }
    bytes += size;
    count++;
  }
  return n + 1;
});
function downloadExample() {
  const blob = new Blob([JSON.stringify(EXAMPLE, null, 2) + '\n'], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'nft-set-example.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

const myCollections = computed(() => mine.value.filter((c) => c.template === 'nft'));
const lockSchedule = computed(() => {
  if (lk.mode === 'date') return { start: utcSeconds(lk.unlock), duration: 0, cliff: 0 };
  const start = utcSeconds(lk.start);
  const end = utcSeconds(lk.end);
  const cliff = lk.cliff ? Math.max(0, utcSeconds(lk.cliff) - start) : 0;
  return { start, duration: Math.max(0, end - start), cliff };
});
// The unlock drawn as a line from today: flat while locked, then up at once or little by little.
const lockShape = computed(() => {
  const s = lockSchedule.value;
  const line = (d) => ({ line: d, area: `${d} V70 H0 Z` });
  const now = Math.floor(Date.now() / 1000);
  const end = s.start + s.duration;
  if (lk.mode === 'date' || !(end > s.start)) return line('M0 69 H190 V6 H240');
  const from = Math.min(now, s.start);
  const x = (t) => Math.round((Math.max(0, Math.min(1, (t - from) / (end - from))) * 218) * 10) / 10;
  const first = s.cliff ? 69 - (s.cliff / s.duration) * 63 : 69;
  return line(`M0 69 H${x(s.start + s.cliff)} V${Math.round(first * 10) / 10} L218 6 H240`);
});
const lockSymbol = computed(() => (lk.asset === 'coin' ? S.value : lk.tokenInfo ? lk.tokenInfo.symbol : 'tokens'));
const folderLeft = computed(() => (mt.info && mt.info.max ? Math.max(0, mt.info.max - mt.info.minted) : null));

const problems = computed(() => {
  const p = [];
  const nameSymbol = (o, what) => {
    if (!o.name.trim() || o.name.trim().length > 40) p.push(`Give the ${what} a name of up to 40 characters.`);
    if (!/^[A-Za-z0-9]{1,11}$/.test(o.symbol.trim())) p.push('The symbol is 1 to 11 letters or digits.');
    if (reservedName(o.name) || reservedSymbol(o.symbol)) p.push(`The names and symbols of the ${chainName()} coins are reserved.`);
    else if (!isTestnet() && (KNOWN.test(o.symbol.trim()) || KNOWN_NAMES.test(o.name))) p.push('This is the name or symbol of a well-known coin. On mainnet a token here would not be backed by it, so the Studio does not make one.');
  };
  if (kind.value === 'token') {
    nameSymbol(tk, 'token');
    const d = tk.decimals;
    const dOk = Number.isInteger(d) && d >= 0 && d <= 18;
    if (!dOk) p.push('Decimals are a whole number from 0 to 18.');
    if (!num(tk.supply)) p.push('Enter the starting supply as a number.');
    else if (dOk && tooFine(tk.supply, d)) p.push(`With ${d} decimals the starting supply has ${digitsText(d)}.`);
    if (tk.mode === 'capped') {
      if (!num(tk.max) || Number(num(tk.max)) <= 0) p.push('The maximum supply must be at least the starting supply.');
      else if (dOk && tooFine(tk.max, d)) p.push(`With ${d} decimals the maximum supply has ${digitsText(d)}.`);
      else if (dOk && num(tk.supply) && !tooFine(tk.supply, d) && unitsOf(tk.max, d) < unitsOf(tk.supply, d)) p.push('The maximum supply must be at least the starting supply.');
    }
  } else if (kind.value === 'meme') {
    nameSymbol(mm, 'coin');
    if (!num(mm.supply) || Number(num(mm.supply)) <= 0) p.push('Enter the supply as a number.');
    else if (tooFine(mm.supply, 18)) p.push(`The supply has ${digitsText(18)}.`);
  } else if (kind.value === 'nft') {
    nameSymbol(nf, 'collection');
    if (nf.limited && (!/^\d+$/.test(String(nf.max)) || Number(nf.max) < 1)) p.push('Enter how many NFTs the collection may hold.');
    if (!(Number(nf.royalty) >= 0 && Number(nf.royalty) <= 10)) p.push('Royalty is between 0 and 10%.');
    if (nf.where === 'folder' && !baseOk(nf.base)) p.push('The folder link starts with ipfs://, https:// or ar:// and ends with a /.');
  } else if (kind.value === 'mint') {
    if (!isAddress(mt.collection || '')) p.push('Choose one of your collections or paste its address.');
    else if (mt.info && acct.value && mt.info.owner !== acct.value) p.push('Only the owner of this collection can add NFTs to it.');
    if (mt.to && !isAddress(mt.to)) p.push('The receiver is not a valid address.');
    if (mt.mode === 'one') {
      if (!mt.name.trim()) p.push('Give the NFT a name.');
      if (mt.imgSource === 'upload' && !mt.image) p.push('Add a picture.');
      if (mt.imgSource === 'link' && !isLink(mt.link)) p.push('The picture link starts with https://, ipfs:// or ar://.');
    } else if (mt.mode === 'json') {
      if (!mt.items.length) p.push('Choose the JSON file of your set.');
      if (setStats.value.missing) p.push(`${setStats.value.missing} pictures named in the JSON are not among the chosen picture files.`);
      if (mt.info && mt.info.max && mt.items.length > folderLeft.value) p.push(`The collection has room for ${folderLeft.value} more NFTs.`);
    } else {
      if (!(Number(mt.count) >= 1 && Number.isInteger(Number(mt.count)))) p.push('Enter how many NFTs to mint.');
      if (mt.info && !mt.info.base) p.push('This collection has no folder link. Use one NFT or a JSON set instead.');
      if (mt.info && mt.info.max && Number(mt.count) > folderLeft.value) p.push(`The collection has room for ${folderLeft.value} more NFTs.`);
    }
  } else {
    if (lk.asset === 'token' && !lk.tokenInfo) p.push('Paste the address of the token to lock.');
    const ld = lk.asset === 'token' && lk.tokenInfo ? lk.tokenInfo.decimals : 18;
    if (!num(lk.amount) || Number(num(lk.amount)) <= 0) p.push('Enter how much to lock.');
    else if (tooFine(lk.amount, ld)) p.push(`${lockSymbol.value} has ${ld} decimals: the amount has ${digitsText(ld)}.`);
    // the lock is made first and the tokens are sent after it: more than the wallet holds would leave an empty lock
    else if (lk.asset === 'token' && lk.tokenInfo && lk.tokenInfo.balance != null && unitsOf(lk.amount, ld) > lk.tokenInfo.balance) p.push(`You hold less ${lockSymbol.value} than this amount.`);
    if (lk.beneficiary && !isAddress(lk.beneficiary)) p.push('The receiver is not a valid address.');
    if (lk.mode === 'date' && !(utcSeconds(lk.unlock) > Date.now() / 1000)) p.push('The unlock date must be in the future.');
    if (lk.mode === 'linear') {
      if (!(utcSeconds(lk.end) > utcSeconds(lk.start))) p.push('The end must come after the start.');
      // an end already past is a lock that is unlocked in full the moment it is made
      else if (!(utcSeconds(lk.end) > Date.now() / 1000)) p.push('The end must be in the future: a lock that has already ended is unlocked at once.');
      if (lk.cliff && !(utcSeconds(lk.cliff) >= utcSeconds(lk.start) && utcSeconds(lk.cliff) <= utcSeconds(lk.end))) p.push('The first unlock must be between the start and the end.');
    }
  }
  return p;
});
const touched = computed(() => !!(tk.name || mm.name || nf.name || mt.name || mt.items.length || lk.amount || mt.collection));
const ready = computed(() => !!acct.value && !problems.value.length && !busy.value);
const goLabel = computed(() => {
  if (busy.value) return step.value || 'Working…';
  if (kind.value === 'mint') {
    if (mt.mode === 'json') return mt.items.length ? `Mint ${group(mt.items.length)} NFTs` : 'Mint the set';
    if (mt.mode === 'folder') return `Mint ${group(Number(mt.count) || 0)} NFTs`;
    return 'Mint NFT';
  }
  return { token: 'Create token', meme: 'Launch meme coin', nft: 'Create collection', lock: 'Create the lock' }[kind.value];
});
const confirmations = computed(() => {
  if (kind.value === 'mint' && mt.mode === 'json') return estBatches.value || 1;
  if (kind.value === 'mint' && mt.mode === 'folder') return Math.max(1, Math.ceil((Number(mt.count) || 0) / 500));
  if ((kind.value === 'meme' && mm.renounce) || (kind.value === 'lock' && lk.asset === 'token')) return 2;
  return 1;
});

async function verifyLater(address) {
  for (let i = 0; i < 12; i++) {
    try {
      return await post('/studio/verify', { address });
    } catch (e) {
      if (e.status !== 404) return null;
      await new Promise((r) => setTimeout(r, 2500));
    }
  }
  return null;
}
// me: the account the run was started with (it owns the contract and gets the NFTs); another one in the wallet is refused
async function send(me, tx, label) {
  step.value = `${label}: confirm in your wallet…`;
  const hash = await sendTransaction({ ...tx, expect: me });
  step.value = `${label}…`;
  return mustSucceed(await waitForReceipt(hash), `${label} did not go through. Check your wallet for the reason.`);
}
const mintedIds = (rc, address) => (rc.logs || []).filter((l) => l.address.toLowerCase() === address.toLowerCase() && l.topics[0] === TRANSFER).map((l) => BigInt(l.topics[3]));

async function runMint(me) {
  const address = getAddress(mt.collection);
  const to = mt.to ? getAddress(mt.to) : me;
  const ids = [];
  if (mt.mode === 'one') {
    const attributes = mt.traits.filter((t) => t.type.trim() && String(t.value).trim()).map((t) => ({ trait_type: t.type.trim(), value: t.value.trim() }));
    const meta = { name: mt.name.trim(), description: mt.description.trim(), image: mt.imgSource === 'upload' ? mt.image : mt.link.trim(), ...(attributes.length ? { attributes } : {}) };
    const rc = await send(me, { to: address, data: encodeFunctionData({ abi: NFT, functionName: 'mint', args: [to, dataJson(meta)] }) }, 'Minting');
    ids.push(...mintedIds(rc, address));
    result.value = { kind: 'mint', address: address.toLowerCase(), ids: ids.map(String), count: ids.length, name: meta.name };
    Object.assign(mt, { name: '', description: '', image: '', link: '', traits: [{ type: '', value: '' }] });
    return;
  }
  if (mt.mode === 'folder') {
    const asked = mt.count;
    let left = Number(asked);
    let round = 0;
    const rounds = Math.ceil(left / 500);
    while (left > 0) {
      const n = Math.min(500, left);
      round++;
      const rc = await send(me, { to: address, data: encodeFunctionData({ abi: NFT, functionName: 'mintMany', args: [to, BigInt(n)] }) }, rounds > 1 ? `Minting ${n} (${round} of ${rounds})` : `Minting ${n} NFTs`);
      ids.push(...mintedIds(rc, address));
      left -= n;
      mt.count = String(left); // only what is still to mint, so a stopped run can continue
    }
    mt.count = asked;
    result.value = { kind: 'mint', address: address.toLowerCase(), ids: ids.map(String), count: ids.length };
    return;
  }
  // A JSON set: pictures shrunk and put inside each NFT's metadata, then minted in batches.
  const uris = [];
  for (let i = 0; i < mt.items.length; i++) {
    const it = { ...mt.items[i] };
    if (itemPicture(it) === 'upload') {
      step.value = `Preparing pictures ${i + 1} of ${mt.items.length}…`;
      it.image = await shrink(mt.files[baseName(it.image)]);
    }
    uris.push(dataJson(it));
  }
  const batches = [];
  let cur = [];
  let bytes = 0;
  for (const u of uris) {
    const size = bytesOf(u);
    if (cur.length && (bytes + size > BATCH_BYTES || cur.length >= BATCH_COUNT)) {
      batches.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(u);
    bytes += size;
  }
  if (cur.length) batches.push(cur);
  for (let b = 0; b < batches.length; b++) {
    const rc = await send(me, { to: address, data: encodeFunctionData({ abi: NFT, functionName: 'mintBatch', args: [to, batches[b]] }) }, `Batch ${b + 1} of ${batches.length} (${batches[b].length} NFTs)`);
    ids.push(...mintedIds(rc, address));
    // Keep only what is still to mint, so a stopped run can continue without minting twice.
    mt.items = mt.items.slice(batches[b].length);
  }
  result.value = { kind: 'mint', address: address.toLowerCase(), ids: ids.map(String), count: ids.length };
}

async function run() {
  if (!ready.value || busy.value) return;
  busy.value = true;
  msg.value = '';
  result.value = null;
  try {
    const me = acct.value;
    if (kind.value === 'mint') {
      try { await runMint(me); } finally { mt.info = await readCollection(mt.collection).catch(() => mt.info); }
      return;
    }
    let data;
    let value = 0n;
    let extra = {};
    if (kind.value === 'token' || kind.value === 'meme') {
      const o = kind.value === 'token' ? tk : mm;
      const d = kind.value === 'token' ? Number(tk.decimals) : 18;
      const init = parseUnits(num(o.supply) || '0', d);
      const max = kind.value === 'token' && tk.mode === 'capped' ? parseUnits(num(tk.max), d) : init;
      const about = o.image || o.desc.trim() ? dataJson({ name: o.name.trim(), symbol: o.symbol.trim().toUpperCase(), description: o.desc.trim(), ...(o.image ? { image: o.image } : {}) }) : '';
      data = encodeDeployData({ abi: T.templates.token.abi, bytecode: T.templates.token.bytecode, args: [o.name.trim(), o.symbol.trim().toUpperCase(), d, init, max, me, about] });
      extra = { symbol: o.symbol.trim().toUpperCase(), decimals: d, image: o.image || '' };
    } else if (kind.value === 'nft') {
      const bps = Math.round(Number(nf.royalty || 0) * 100);
      const about = nf.desc.trim() || nf.image ? dataJson({ name: nf.name.trim(), description: nf.desc.trim(), ...(nf.image ? { image: nf.image } : {}) }) : '';
      const base = nf.where === 'folder' ? nf.base.trim() : '';
      data = encodeDeployData({ abi: NFT, bytecode: T.templates.nft.bytecode, args: [nf.name.trim(), nf.symbol.trim().toUpperCase(), nf.limited ? BigInt(nf.max) : 0n, me, bps, me, base, about] });
    } else {
      const s = lockSchedule.value;
      const who = lk.beneficiary ? getAddress(lk.beneficiary) : me;
      if (lk.asset === 'coin') value = parseUnits(num(lk.amount), 18);
      data = encodeDeployData({ abi: T.templates.vesting.abi, bytecode: T.templates.vesting.bytecode, args: [who, BigInt(s.start), BigInt(s.duration), BigInt(s.cliff)] });
    }
    const rc = await send(me, { data, value }, 'Creating the contract');
    if (!rc.contractAddress) throw new Error('The contract was not created. Check your wallet for the reason.');
    const address = rc.contractAddress.toLowerCase();
    let funded = null;
    let unsure = false; // the second transaction was sent, but its result is not known
    const second = (e) => { unsure = !!(e && e.unsure); return null; };
    if (kind.value === 'lock' && lk.asset === 'token') {
      const r2 = await send(me, { to: lk.tokenInfo.address, data: encodeFunctionData({ abi: ERC20, functionName: 'transfer', args: [address, parseUnits(num(lk.amount), lk.tokenInfo.decimals)] }) }, `Sending the ${lockSymbol.value} into the lock`).catch(second);
      funded = unsure ? null : !!r2;
    }
    step.value = 'Verifying on the explorer…';
    const v = await verifyLater(address);
    let renounced = null;
    if (kind.value === 'meme' && mm.renounce) {
      const r3 = await send(me, { to: address, data: encodeFunctionData({ abi: T.templates.token.abi, functionName: 'renounceOwnership', args: [] }) }, 'Giving up ownership').catch(second);
      renounced = unsure ? null : !!r3;
    }
    result.value = { kind: kind.value, address, verified: !!(v && v.ok), funded, renounced, unsure, ...extra };
    if (kind.value === 'nft') mt.collection = address;
    loadMine();
  } catch (e) {
    msg.value = walletError(e);
  } finally {
    busy.value = false;
    step.value = '';
  }
}

async function addToWallet(r) {
  try {
    // the token lives on this network: the wallet is on it first, or the token is added to another chain
    await ensureChain();
    const options = { address: r.address, symbol: r.symbol, decimals: r.decimals };
    // Some wallets refuse a data: picture; then add the token without it.
    try {
      await rpcCall('wallet_watchAsset', { type: 'ERC20', options: r.image ? { ...options, image: r.image } : options });
    } catch (e) {
      if (!r.image || e.code === 4001) throw e;
      await rpcCall('wallet_watchAsset', { type: 'ERC20', options });
    }
  } catch (e) {
    toast(walletError(e));
  }
}

async function loadMine() {
  if (!acct.value) return (mine.value = []);
  try {
    const r = await api(`/studio/created?by=${acct.value}`);
    mine.value = r.contracts || [];
    for (const c of mine.value.slice(0, 40)) {
      if (details[c.address]) continue;
      api(`/contract/${c.address}`).then((x) => {
        details[c.address] = Object.fromEntries((x.constructorDecoded || []).map((a) => [a.name, a.value]));
      }).catch(() => {});
    }
  } catch {
    mine.value = [];
  }
}
const rowTitle = (c) => {
  const d = details[c.address];
  if (!d) return short(c.address, 8, 6);
  if (c.template === 'vesting') return `Lock for ${short(d.beneficiary || '', 6, 4)}`;
  return `${d.name_ || ''} (${d.symbol_ || ''})`;
};
const rowSub = (c) => {
  const d = details[c.address];
  if (!d) return '';
  if (c.template === 'token') return String(d.maxSupply_) === String(d.initialSupply) ? `Fixed supply of ${group(formatUnits(BigInt(d.initialSupply), Number(d.decimals_ ?? 18)))}` : 'Can mint more up to its cap';
  if (c.template === 'nft') return `${Number(d.maxSupply_) ? `Up to ${group(d.maxSupply_)} NFTs` : 'No limit'}${d.baseURI_ ? ' · IPFS folder' : ''}`;
  const start = Number(d.startTimestamp);
  return Number(d.durationSeconds) ? `Unlocks ${dateOf(start + Number(d.cliffSeconds || 0))} to ${dateOf(start + Number(d.durationSeconds))}` : `Unlocks ${dateOf(start)}`;
};
const KIND_LABEL = { token: 'Token', nft: 'NFT collection', vesting: 'Token lock' };
function mintInto(c) {
  if (busy.value) return; // the choice stays as it is while a contract is being made
  kind.value = 'mint';
  mt.collection = c.address;
  window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
// a lock holds the coin, tokens, or both: each has its own release, and only what is unlocked now can go
async function release(c) {
  const me = wallet.account;
  const abi = T.templates.vesting.abi;
  try {
    // a lock made with the first template could give up its owner, and a release then pays the zero address: the coin is burned,
    // so nothing is sent from here
    if (/^0x0{40}$/i.test(String(await call(c.address, abi, 'owner', [])))) return toast('This lock has no receiver any more (its owner was given up), so a release would burn what it holds. Nothing was sent.');
    const held = ((await api(`/address/${c.address}`)).holdings || []).filter((h) => h.kind === 'ERC-20').slice(0, 20);
    const out = [];
    if ((await call(c.address, abi, 'releasable', [])) > 0n) out.push({ args: [], what: S.value });
    for (const h of held) if ((await call(c.address, abi, 'releasable', [getAddress(h.token)]).catch(() => 0n)) > 0n) out.push({ args: [getAddress(h.token)], what: h.symbol || short(h.token, 6, 4) });
    if (!out.length) return toast('Nothing is unlocked right now');
    for (const o of out) await send(me, { to: c.address, data: encodeFunctionData({ abi, functionName: 'release', args: o.args }) }, `Releasing ${o.what}`);
    toast(`The unlocked ${out.map((o) => o.what).join(' and ')} went to the receiver`);
  } catch (e) {
    toast(walletError(e));
  } finally {
    step.value = '';
  }
}

watch(acct, loadMine);
watch(kind, () => {
  msg.value = '';
  result.value = null;
});
onMounted(() => {
  loadMine();
  // The home page links straight to a choice: /create#token, #meme, #nft, #mint or #lock.
  const h = location.hash.slice(1);
  if (KINDS.some((k) => k.key === h)) kind.value = h;
});
</script>

<template>
  <div>
    <PageHead art="token" :crumbs="['Create']" title="Create" quiet="your own contract, no code."
      sub="A token, a meme coin, an NFT collection or a token lock. It is deployed from your own wallet and verified on the explorer automatically." />
    <div class="wrap desk pg-wrap">
      <section class="card pg-win" aria-label="What to make">
        <div class="card-h"><h2>What to make</h2><span class="tag-r">{{ isTestnet() ? 'Test coins, no value' : 'Verified automatically' }}</span></div>
        <div class="cr-kinds" role="radiogroup" aria-label="What to make" data-tour="create-kinds">
          <button v-for="k in KINDS" :key="k.key" type="button" role="radio" class="cr-kind" :class="{ on: kind === k.key }" :aria-checked="kind === k.key ? 'true' : 'false'" :data-kind="k.key" :disabled="!!busy" @click="kind = k.key">
            <b>{{ k.title }}</b><small>{{ k.std }}</small>
            <span class="p">{{ k.text }}</span>
          </button>
        </div>
      </section>

      <div class="pg-deal">
        <!-- The form. -->
        <section class="card cr-form" data-tour="create-form" :aria-label="FORM[kind]" :inert="!!busy">
          <div class="card-h"><h2>{{ FORM[kind] }}</h2><span class="tag-r">{{ KINDS.find((k) => k.key === kind).std }}</span></div>
          <div class="card-b cr-b">
          <template v-if="kind === 'token'">
            <div class="cr-row">
              <label class="field"><span>Name</span><input v-model="tk.name" maxlength="40" placeholder="Blue Harbor" data-test="token-name"></label>
              <label class="field"><span>Symbol</span><input v-model="tk.symbol" maxlength="11" placeholder="HARBOR" data-test="token-symbol" @input="tk.symbol = tk.symbol.toUpperCase()"></label>
            </div>
            <div class="cr-row cr-cover">
              <label class="cr-drop small round" :class="{ has: !!tk.image }"><input type="file" accept="image/*" data-test="token-logo" @change="pickPicture($event, (v) => (tk.image = v), 8000)">
                <img v-if="tk.image" :src="tk.image" alt=""><span v-else class="cr-drop-t"><Icon name="upload" /><b>Coin picture</b><small>Square works best; kept in the token</small></span>
              </label>
              <label class="field"><span>About the token (optional)</span><textarea v-model="tk.desc" rows="4" maxlength="400" class="cr-text" placeholder="What the token is for"></textarea></label>
            </div>
            <label class="field"><span>Starting supply, all sent to you</span>
              <div class="pg-amount"><input v-model="tk.supply" inputmode="decimal" placeholder="1000000" data-test="token-supply"><em>{{ tk.symbol || 'tokens' }}</em></div>
            </label>
            <div class="field"><span>Supply</span>
              <div class="pg-chips">
                <button type="button" :class="{ on: tk.mode === 'fixed' }" @click="tk.mode = 'fixed'">Fixed forever</button>
                <button type="button" :class="{ on: tk.mode === 'capped' }" data-test="token-capped" @click="tk.mode = 'capped'">I can mint more, up to a cap</button>
              </div>
            </div>
            <label v-if="tk.mode === 'capped'" class="field"><span>Maximum supply</span>
              <div class="pg-amount"><input v-model="tk.max" inputmode="decimal" placeholder="2000000" data-test="token-max"><em>{{ tk.symbol || 'tokens' }}</em></div>
            </label>
            <details class="cr-more"><summary>Advanced</summary>
              <label class="field"><span>Decimals (18 is the usual)</span><input v-model.number="tk.decimals" type="number" min="0" max="18"></label>
            </details>
          </template>

          <template v-else-if="kind === 'meme'">
            <div class="cr-row">
              <label class="field"><span>Name</span><input v-model="mm.name" maxlength="40" placeholder="Reef Frog" data-test="meme-name"></label>
              <label class="field"><span>Symbol</span><input v-model="mm.symbol" maxlength="11" placeholder="RFROG" data-test="meme-symbol" @input="mm.symbol = mm.symbol.toUpperCase()"></label>
            </div>
            <div class="cr-row cr-cover">
              <label class="cr-drop small round" :class="{ has: !!mm.image }"><input type="file" accept="image/*" data-test="meme-logo" @change="pickPicture($event, (v) => (mm.image = v), 8000)">
                <img v-if="mm.image" :src="mm.image" alt=""><span v-else class="cr-drop-t"><Icon name="upload" /><b>Coin picture</b><small>Square works best; kept in the token</small></span>
              </label>
              <label class="field"><span>About the coin (optional)</span><textarea v-model="mm.desc" rows="4" maxlength="400" class="cr-text" placeholder="The story of your coin"></textarea></label>
            </div>
            <label class="field"><span>Supply, all sent to you, fixed forever</span>
              <div class="pg-amount"><input v-model="mm.supply" inputmode="numeric" data-test="meme-supply"><em>{{ mm.symbol || 'coins' }}</em></div>
              <small class="cr-hint">{{ num(mm.supply) ? group(num(mm.supply)) : '' }} · 18 decimals</small>
            </label>
            <label class="cr-check"><input v-model="mm.renounce" type="checkbox" data-test="meme-renounce"><span><b>Give up ownership right after launch</b><small>The contract then has no owner at all: nobody can ever mint more or change anything. Buyers look for this.</small></span></label>
          </template>

          <template v-else-if="kind === 'nft'">
            <div class="cr-row">
              <label class="field"><span>Collection name</span><input v-model="nf.name" maxlength="40" placeholder="Reef Garden" data-test="nft-name"></label>
              <label class="field"><span>Symbol</span><input v-model="nf.symbol" maxlength="11" placeholder="REEF" data-test="nft-symbol" @input="nf.symbol = nf.symbol.toUpperCase()"></label>
            </div>
            <div class="cr-row cr-cover">
              <label class="cr-drop small" :class="{ has: !!nf.image }"><input type="file" accept="image/*" data-test="nft-cover" @change="pickPicture($event, (v) => (nf.image = v))">
                <img v-if="nf.image" :src="nf.image" alt=""><span v-else class="cr-drop-t"><Icon name="upload" /><b>Collection picture</b><small>Optional; kept on the chain</small></span>
              </label>
              <label class="field"><span>About the collection (optional)</span><textarea v-model="nf.desc" rows="5" maxlength="600" class="cr-text" placeholder="What the collection is about"></textarea></label>
            </div>
            <div class="field"><span>Size</span>
              <div class="pg-chips">
                <button type="button" :class="{ on: !nf.limited }" @click="nf.limited = false">No limit</button>
                <button type="button" :class="{ on: nf.limited }" data-test="nft-limited" @click="nf.limited = true">A fixed number</button>
              </div>
            </div>
            <label v-if="nf.limited" class="field"><span>Most NFTs this collection will ever hold</span><input v-model="nf.max" type="number" min="1" data-test="nft-max"></label>
            <div class="field"><span>Where each NFT's data lives</span>
              <div class="pg-chips">
                <button type="button" :class="{ on: nf.where === 'here' }" @click="nf.where = 'here'">On the chain, added here</button>
                <button type="button" :class="{ on: nf.where === 'folder' }" data-test="nft-folder" @click="nf.where = 'folder'">In my IPFS or web folder</button>
              </div>
              <small class="cr-hint">{{ nf.where === 'here' ? 'Upload pictures or a JSON set on the next step. Nothing depends on a web host.' : 'NFT number N reads N.json from the folder, so 115 NFTs mint in one transaction.' }}</small>
            </div>
            <label v-if="nf.where === 'folder'" class="field"><span>Folder link</span><input v-model="nf.base" placeholder="ipfs://bafy…/" data-test="nft-base"></label>
            <label class="field"><span>Royalty on resales (asked of marketplaces, paid to you)</span>
              <div class="pg-amount cr-small"><input v-model="nf.royalty" type="number" min="0" max="10" step="0.5"><em>%</em></div>
            </label>
          </template>

          <template v-else-if="kind === 'mint'">
            <label class="field"><span>Collection</span>
              <select v-if="myCollections.length" v-model="mt.collection" data-test="mint-collection">
                <option value="">Choose a collection</option>
                <option v-for="c in myCollections" :key="c.address" :value="c.address">{{ rowTitle(c) }} · {{ short(c.address, 6, 4) }}</option>
              </select>
              <input v-else v-model="mt.collection" placeholder="0x… (a collection you made here)" data-test="mint-collection">
              <small v-if="mt.info" class="cr-hint">{{ group(mt.info.minted) }} minted{{ mt.info.max ? ` of ${group(mt.info.max)}` : '' }}<template v-if="mt.info.base"> · folder {{ mt.info.base }}</template></small>
            </label>
            <div class="field"><span>How many</span>
              <div class="pg-chips">
                <button type="button" :class="{ on: mt.mode === 'one' }" data-test="mint-one" @click="mt.mode = 'one'">One NFT</button>
                <button type="button" :class="{ on: mt.mode === 'json' }" :disabled="!!(mt.info && !mt.info.batch)" data-test="mint-json" @click="mt.mode = 'json'">A set from JSON</button>
                <button type="button" :class="{ on: mt.mode === 'folder' }" :disabled="!!(mt.info && !mt.info.base)" data-test="mint-folder" @click="mt.mode = 'folder'">By number from the folder</button>
              </div>
            </div>

            <template v-if="mt.mode === 'one'">
              <div class="field"><span>Picture</span>
                <div class="pg-chips">
                  <button type="button" :class="{ on: mt.imgSource === 'upload' }" @click="mt.imgSource = 'upload'">Upload, kept on the chain</button>
                  <button type="button" :class="{ on: mt.imgSource === 'link' }" @click="mt.imgSource = 'link'">Link (https or ipfs)</button>
                </div>
              </div>
              <label v-if="mt.imgSource === 'upload'" class="cr-drop" :class="{ has: !!mt.image }">
                <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" data-test="mint-file" @change="pickPicture($event, (v) => (mt.image = v))">
                <img v-if="mt.image" :src="mt.image" alt="">
                <span v-else class="cr-drop-t"><Icon name="upload" /><b>Choose a picture</b><small>It is made small (about 12 KB) so it can live on the chain with no hosting.</small></span>
              </label>
              <label v-else class="field"><span>Picture link</span><input v-model="mt.link" placeholder="ipfs://… or https://…" data-test="mint-link"></label>
              <label class="field"><span>Name</span><input v-model="mt.name" maxlength="60" placeholder="Reef #1" data-test="mint-name"></label>
              <label class="field"><span>Description</span><textarea v-model="mt.description" rows="3" maxlength="400" class="cr-text" placeholder="What makes this one special" data-test="mint-description"></textarea></label>
              <div class="field"><span>Traits (optional)</span>
                <div v-for="(t, i) in mt.traits" :key="i" class="cr-trait">
                  <input v-model="t.type" :aria-label="`Trait ${i + 1}`" placeholder="Trait, e.g. Color" :data-test="`trait-type-${i}`">
                  <input v-model="t.value" :aria-label="`Value of trait ${i + 1}`" placeholder="Value, e.g. Teal" :data-test="`trait-value-${i}`">
                  <button type="button" class="btn sm icon-only" aria-label="Remove trait" @click="mt.traits.length > 1 ? mt.traits.splice(i, 1) : Object.assign(t, { type: '', value: '' })"><Icon name="x" /></button>
                </div>
                <button type="button" class="pg-link cr-add" @click="mt.traits.push({ type: '', value: '' })">Add a trait</button>
              </div>
            </template>

            <template v-else-if="mt.mode === 'json'">
              <div class="cr-files">
                <label class="cr-drop small" :class="{ has: mt.items.length }">
                  <input type="file" accept="application/json,.json" multiple data-test="mint-json-file" @change="onJson">
                  <span class="cr-drop-t"><Icon name="file" /><b>{{ mt.items.length ? `${group(mt.items.length)} NFTs read` : 'JSON file or files' }}</b><small>One file with a list, or 1.json, 2.json … together</small></span>
                </label>
                <label class="cr-drop small" :class="{ has: Object.keys(mt.files).length }">
                  <input type="file" accept="image/*" multiple data-test="mint-json-images" @change="onImages">
                  <span class="cr-drop-t"><Icon name="upload" /><b>{{ Object.keys(mt.files).length ? `${group(Object.keys(mt.files).length)} pictures chosen` : 'Pictures (optional)' }}</b><small>Matched by the file name in "image", e.g. 1.png</small></span>
                </label>
              </div>
              <p v-if="mt.fileError" class="pg-msg cr-err">{{ mt.fileError }}</p>
              <div v-if="mt.items.length" class="cr-set" data-test="mint-set">
                <div class="cr-set-sum">
                  <span><b>{{ group(setStats.total) }}</b> NFTs</span>
                  <span><b>{{ group(setStats.upload) }}</b> pictures to upload</span>
                  <span><b>{{ group(setStats.link) }}</b> picture links</span>
                  <span :class="{ bad: setStats.missing }"><b>{{ group(setStats.missing) }}</b> pictures missing</span>
                  <span>About <b>{{ estBatches }}</b> {{ estBatches === 1 ? 'transaction' : 'transactions' }}</span>
                </div>
                <ol class="cr-set-list">
                  <li v-for="(it, i) in mt.items.slice(0, 8)" :key="i"><b>{{ it.name }}</b><small>{{ itemPicture(it) === 'upload' ? `picture ${baseName(it.image)}` : itemPicture(it) === 'link' ? 'picture link' : itemPicture(it) === 'missing' ? `missing ${baseName(it.image)}` : 'no picture' }}<template v-if="it.attributes && it.attributes.length"> · {{ it.attributes.length }} traits</template></small></li>
                  <li v-if="mt.items.length > 8" class="cr-set-more">and {{ group(mt.items.length - 8) }} more</li>
                </ol>
              </div>
              <details class="cr-more" open>
                <summary>JSON format</summary>
                <p class="cr-hint">The common NFT metadata format: <code>name</code>, <code>description</code>, <code>image</code> (a file name from the chosen pictures, or an https / ipfs link) and optional <code>attributes</code>.</p>
                <pre class="cr-code">[
  { "name": "Reef #1", "description": "The first reef.", "image": "1.png",
    "attributes": [ { "trait_type": "Color", "value": "Teal" } ] },
  { "name": "Reef #2", "image": "ipfs://bafy…/2.png" }
]</pre>
                <button type="button" class="pg-link" @click="downloadExample">Download an example file</button>
              </details>
            </template>

            <template v-else>
              <label class="field"><span>How many NFTs to mint</span>
                <div class="pg-amount cr-small"><input v-model="mt.count" type="number" min="1" data-test="mint-count"><em>NFTs</em></div>
                <small v-if="mt.info && mt.info.base" class="cr-hint">They become numbers {{ group(mt.info.minted + 1) }} to {{ group(mt.info.minted + (Number(mt.count) || 0)) }} and read {{ mt.info.base }}{{ mt.info.minted + 1 }}.json and so on. Up to 500 per transaction.</small>
              </label>
            </template>
            <label class="field"><span>Send them to (empty: to you)</span><input v-model="mt.to" placeholder="0x…"></label>
          </template>

          <template v-else>
            <div class="field"><span>What to lock</span>
              <div class="pg-chips">
                <button type="button" :class="{ on: lk.asset === 'coin' }" @click="lk.asset = 'coin'">{{ S }}</button>
                <button type="button" :class="{ on: lk.asset === 'token' }" data-test="lock-asset-token" @click="lk.asset = 'token'">A token</button>
              </div>
            </div>
            <label v-if="lk.asset === 'token'" class="field"><span>Token address</span><input v-model="lk.token" placeholder="0x…" data-test="lock-token">
              <small v-if="lk.tokenInfo" class="cr-ok">{{ lk.tokenInfo.symbol }}<template v-if="lk.tokenInfo.balance != null"> · you hold {{ fmt(formatUnits(lk.tokenInfo.balance, lk.tokenInfo.decimals)) }}</template></small>
            </label>
            <label class="field"><span>Amount</span>
              <div class="pg-amount"><input v-model="lk.amount" inputmode="decimal" placeholder="0" data-test="lock-amount"><em>{{ lockSymbol }}</em></div>
            </label>
            <label class="field"><span>Who receives it (empty: you)</span><input v-model="lk.beneficiary" placeholder="0x…" data-test="lock-beneficiary"></label>
            <div class="field"><span>Unlock</span>
              <div class="pg-chips">
                <button type="button" :class="{ on: lk.mode === 'date' }" @click="lk.mode = 'date'">All on one date</button>
                <button type="button" :class="{ on: lk.mode === 'linear' }" data-test="lock-linear" @click="lk.mode = 'linear'">Bit by bit over time</button>
              </div>
            </div>
            <label v-if="lk.mode === 'date'" class="field"><span>Unlock date (UTC)</span><input v-model="lk.unlock" type="date" :min="today()" data-test="lock-date"></label>
            <div v-else class="cr-row three">
              <label class="field"><span>Starts</span><input v-model="lk.start" type="date"></label>
              <label class="field"><span>First unlock (optional)</span><input v-model="lk.cliff" type="date"></label>
              <label class="field"><span>Fully unlocked</span><input v-model="lk.end" type="date"></label>
            </div>
          </template>
          </div>
        </section>

        <!-- What will be made, and the action. -->
        <aside class="card iv pg-act cr-side" :class="{ long: kind === 'nft' || kind === 'mint' }" aria-label="Review and create">
          <div class="cr-prev" :class="{ lock: kind === 'lock' }" aria-hidden="true" data-tour="create-preview">
            <template v-if="kind === 'token' || kind === 'meme'">
              <span class="cr-coin" :style="(kind === 'token' ? tk.image : mm.image) ? {} : avatarStyle((kind === 'token' ? tk.symbol : mm.symbol) || kind)"><img v-if="kind === 'token' ? tk.image : mm.image" :src="kind === 'token' ? tk.image : mm.image" alt=""><b v-else>{{ ((kind === 'token' ? tk.symbol : mm.symbol) || (kind === 'meme' ? 'MEME' : 'TKN')).slice(0, 5) }}</b></span>
              <span class="cr-prev-w"><b class="cr-prev-t">{{ (kind === 'token' ? tk.name : mm.name) || (kind === 'meme' ? 'Your meme coin' : 'Your token') }}</b>
              <span v-if="kind === 'token'" class="cr-prev-s">{{ num(tk.supply) ? group(num(tk.supply)) : '0' }} {{ tk.symbol || 'TKN' }} · {{ tk.mode === 'fixed' ? 'fixed supply' : `up to ${num(tk.max) ? group(num(tk.max)) : '…'}` }}</span>
              <span v-else class="cr-prev-s">{{ num(mm.supply) ? group(num(mm.supply)) : '0' }} {{ mm.symbol || 'MEME' }} · fixed{{ mm.renounce ? ' · no owner' : '' }}</span></span>
            </template>
            <template v-else-if="kind === 'nft'">
              <span class="cr-stack"><i></i><i></i><i :style="nf.image ? {} : avatarStyle(nf.symbol || 'nft')"><img v-if="nf.image" :src="nf.image" alt=""><b v-else>{{ (nf.symbol || 'NFT').slice(0, 5) }}</b></i></span>
              <span class="cr-prev-w"><b class="cr-prev-t">{{ nf.name || 'Your collection' }}</b>
              <span class="cr-prev-s">{{ nf.limited ? `${group(nf.max || 0)} NFTs at most` : 'No limit' }} · {{ Number(nf.royalty || 0) }}% royalty · {{ nf.where === 'folder' ? 'IPFS folder' : 'on the chain' }}</span></span>
            </template>
            <template v-else-if="kind === 'mint'">
              <span class="cr-nft"><img v-if="mt.mode === 'one' && mt.imgSource === 'upload' && mt.image" :src="mt.image" alt=""><span v-else><Icon name="cube" /></span></span>
              <span class="cr-prev-w"><b class="cr-prev-t">{{ mt.mode === 'one' ? mt.name || 'Your NFT' : mt.mode === 'json' ? `${group(mt.items.length)} NFTs` : `${group(Number(mt.count) || 0)} NFTs` }}</b>
              <span class="cr-prev-s">{{ mt.mode === 'one' ? (mt.description ? mt.description.slice(0, 80) : 'Add a picture and a name') : mt.mode === 'json' ? 'Each with its own data on the chain' : 'Read from the collection folder' }}</span></span>
            </template>
            <template v-else>
              <span class="cr-prev-w"><b class="cr-prev-t">{{ num(lk.amount) ? fmt(num(lk.amount)) : '0' }} {{ lockSymbol }}</b>
              <span class="cr-prev-s">for {{ lk.beneficiary && isAddress(lk.beneficiary) ? short(lk.beneficiary, 6, 4) : 'you' }}, {{ lk.mode === 'date' ? 'all of it on one date' : 'a little every second' }}</span></span>
              <span class="cr-when">
                <svg viewBox="0 0 240 70" preserveAspectRatio="none"><path class="a" :d="lockShape.area" /><path class="l" :d="lockShape.line" /></svg>
                <span class="x"><span>Today</span><span v-if="lk.mode === 'date'">Unlocks {{ dateOf(lockSchedule.start) }}</span><span v-else>{{ dateOf(lockSchedule.start + lockSchedule.cliff) }} to {{ dateOf(lockSchedule.start + lockSchedule.duration) }}</span></span>
              </span>
            </template>
          </div>

          <dl class="pg-rows">
            <div><dt>Network</dt><dd>{{ chainName() }}</dd></div>
            <div><dt>Owner</dt><dd class="mono">{{ acct ? short(acct, 6, 4) : 'connect a wallet' }}</dd></div>
            <div><dt>Contract</dt><dd>{{ kind === 'token' || kind === 'meme' ? 'OysBioStudioToken' : kind === 'lock' ? 'OysBioStudioVesting' : 'OysBioStudioNFT' }}</dd></div>
            <div><dt>Wallet confirmations</dt><dd>{{ confirmations }}, {{ confirmations === 1 ? 'with a small fee' : 'each with a small fee' }} in {{ S }}</dd></div>
          </dl>

          <ul v-if="problems.length && touched" class="cr-problems">
            <li v-for="p in problems" :key="p">{{ p }}</li>
          </ul>
          <div class="pg-do">
          <button type="button" class="btn primary pg-cta" :disabled="!ready" :data-busy="busy ? 1 : 0" data-test="create" data-tour="create-go" @click="run">
            {{ goLabel }}
          </button>
          <p v-if="msg" class="pg-msg cr-err" data-test="create-msg">{{ msg }}</p>
          <p class="pg-small">You are the issuer of what you make here. OysBio does not review, list or endorse tokens, meme coins or NFTs made with these templates, and a lock cannot be undone early.</p>
          </div>
        </aside>
      </div>

      <!-- Done. -->
      <section v-if="result" class="card cr-done" data-test="create-done">
        <Spot :k="result.kind === 'mint' ? 'nft' : result.kind" />
        <div>
          <h3>{{ result.kind === 'mint' ? (result.count > 1 ? `${group(result.count)} NFTs minted` : `NFT #${result.ids[0] || '?'} minted`) : { token: 'Your token is live', meme: 'Your meme coin is live', nft: 'Your collection is live', lock: 'Your lock is live' }[result.kind] }}</h3>
          <p>
            <span class="mono" data-test="created-address">{{ result.address }}</span>
            <button type="button" class="pg-link" @click="copy(result.address)">Copy</button>
            <span v-if="result.kind === 'mint' && result.count > 1">numbers {{ result.ids[0] }} to {{ result.ids[result.ids.length - 1] }}</span>
          </p>
          <div class="cr-done-chips">
            <span v-if="result.kind !== 'mint'" class="pg-badge" :class="result.verified ? 'ok' : 'warn'" data-test="created-verified">{{ result.verified ? 'Verified on the explorer' : 'Verification pending' }}</span>
            <span v-if="result.renounced === true" class="pg-badge ok" data-test="created-renounced">Ownership given up</span>
            <span v-if="result.renounced === false" class="pg-badge warn">Still owned by you: give it up from the explorer</span>
            <span v-if="result.unsure" class="pg-badge warn">The last transaction is not confirmed yet: look for it before you send it again</span>
            <span v-if="result.funded === false" class="pg-badge bad">Tokens not sent yet: send them to the lock address</span>
          </div>
        </div>
        <div class="cr-done-b">
          <a class="btn" :href="explorerHref(result.kind === 'lock' ? `/address/${result.address}` : `/token/${result.address}`)">Open on the explorer <span aria-hidden="true">↗</span></a>
          <button v-if="result.kind === 'token' || result.kind === 'meme'" type="button" class="btn" @click="addToWallet(result)">Add to wallet</button>
          <button v-if="result.kind === 'nft'" type="button" class="btn primary" data-test="add-first" @click="kind = 'mint'">Add the first NFTs</button>
        </div>
      </section>

      <!-- What this wallet made. -->
      <section class="card">
        <div class="card-h" data-tour="create-mine"><h2>Your contracts</h2><span class="tag-r">{{ acct ? (mine.length ? `${mine.length} made with this wallet` : 'This wallet') : 'Not connected' }}</span></div>
        <p v-if="!mine.length" class="pg-empty"><Spot :k="acct ? 'empty' : 'wallet'" /><b>{{ acct ? 'Nothing made yet' : 'Connect a wallet to see them' }}</b>What you make on {{ chainName() }} shows up in this list.</p>
        <ul v-else class="cr-list" data-test="my-contracts">
          <li v-for="c in mine" :key="c.address">
            <span class="cr-list-t"><b>{{ rowTitle(c) }}</b><small>{{ KIND_LABEL[c.template] || c.name }} · {{ rowSub(c) }}</small></span>
            <span class="cr-list-b">
              <button v-if="c.template === 'nft'" type="button" class="btn sm" @click="mintInto(c)">Add NFTs</button>
              <button v-if="c.template === 'vesting'" type="button" class="btn sm" @click="release(c)">Release unlocked</button>
              <a class="btn sm" :href="explorerHref(c.template === 'vesting' ? `/address/${c.address}` : `/token/${c.address}`)">Explorer <span aria-hidden="true">↗</span></a>
            </span>
          </li>
        </ul>
      </section>

      <section class="card pg-help">
        <div>
          <h3>How it works</h3>
          <ol>
            <li><b>Fill in</b>Pick what to make and give the details. The light panel shows what you will get.</li>
            <li><b>Confirm</b>Your wallet asks you to sign. A token lock also sends the tokens, a meme coin also gives up ownership, and a large NFT set is minted in a few batches.</li>
            <li><b>It is yours</b>The contract is yours from the first block. The explorer recognises the template and shows its source as verified.</li>
          </ol>
        </div>
        <div>
          <h3>Good to know</h3>
          <ul>
            <li><b>Token.</b> The whole starting supply goes to you. With a cap you can mint more later; give up that right any time with <code>renounceOwnership</code>.</li>
            <li><b>Meme coin.</b> A token with a fixed supply. Giving up ownership is final, which is the point.</li>
            <li><b>NFTs.</b> Pictures you upload are made small and stored on the chain inside each NFT's data. For big or high-resolution sets, put the pictures and 1.json, 2.json … in an IPFS folder and mint by number. A folder link can be fixed until you freeze it on the explorer (<code>freezeMetadata</code>).</li>
            <li><b>Lock.</b> Nobody, not even you, can take it back early. Anyone may press release; the unlocked part always goes to the receiver. A lock always keeps a receiver: it can be handed to another address (<code>transferOwnership</code>), never given up.</li>
          </ul>
        </div>
        <p class="pg-foot">Templates: OysBioStudioToken, OysBioStudioNFT and OysBioStudioVesting, built on OpenZeppelin 5.4.0 and compiled with solc {{ T.compiler }} for the OysBio EVM. They are part of the OysBio security review.</p>
      </section>
    </div>
  </div>
</template>

<style scoped>
/* what to make: five hairline cells, the chosen one lit */
.cr-kinds { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); }
.cr-kind { position: relative; display: flex; flex-direction: column; gap: 3px; padding: 22px 22px 24px; border: 0; border-radius: 0; background: none; box-shadow: -1px 0 0 var(--hair), 0 -1px 0 var(--hair); color: var(--t1); font: inherit; text-align: left; cursor: pointer; transition: background-color .2s; }
.cr-kind b { font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); padding-right: 26px; }
.cr-kind small { font: 400 var(--fs-small)/var(--lh-small) var(--font); color: var(--t3); }
.cr-kind .p { margin-top: 10px; font-size: var(--fs-small); line-height: var(--lh-small); color: var(--t2); text-wrap: pretty; }
.cr-kind::after { content: ''; position: absolute; top: 25px; right: 20px; box-sizing: border-box; width: 18px; height: 18px; border: 1.5px solid rgba(232, 246, 236, .3); border-radius: 50%; }
.cr-kind:hover { background: rgba(232, 246, 236, .035); }
.cr-kind.on { background: rgba(232, 246, 236, .075); }
.cr-kind.on::after { border: 5.5px solid #f3f7ee; }
.cr-kind:focus-visible { outline: 2px solid var(--t1); outline-offset: -4px; border-radius: 18px; }
.cr-kinds { overflow: hidden; }

/* the form */
.cr-b { display: grid; gap: 20px; }
.cr-b .field { margin: 0; }
.cr-row { display: grid; grid-template-columns: minmax(0, 1fr) 160px; gap: 14px; }
.cr-row.three { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.cr-row.cr-cover { grid-template-columns: 180px minmax(0, 1fr); }
.cr-small { max-width: 240px; }
.cr-b .cr-text { font-family: var(--font); font-size: var(--fs-body); }
.cr-hint { color: var(--t3); font-size: var(--fs-small); line-height: var(--lh-small); overflow-wrap: anywhere; }
.cr-more { border-top: 1px solid var(--hair); padding-top: 16px; }
.cr-more summary { width: fit-content; cursor: pointer; color: var(--t2); font-size: var(--fs-small); }
.cr-more summary:hover { color: var(--t1); }
.cr-more > .field { margin-top: 14px; max-width: 220px; }
.cr-more > p { margin: 12px 0 10px; }
.cr-code { margin: 0 0 12px; padding: 16px 18px; border-radius: 16px; background: rgba(2, 14, 13, .45); color: var(--t2); font: 400 var(--fs-mono)/var(--lh-mono) var(--mono); white-space: pre; overflow-x: auto; }
.cr-ok { color: var(--ok); }
.cr-check { display: flex; gap: 14px; align-items: flex-start; padding: 18px 20px; border: 1px solid var(--hair-2); border-radius: 18px; cursor: pointer; }
.cr-check input { flex: none; width: 18px; height: 18px; margin-top: 2px; accent-color: #d3f5e3; }
.cr-check span { display: grid; gap: 4px; }
.cr-check b { font-weight: 500; }
.cr-check small { color: var(--t3); font-size: var(--fs-small); line-height: var(--lh-small); }
.cr-drop { position: relative; display: grid; place-items: center; min-height: 180px; border: 1px dashed rgba(232, 246, 236, .24); border-radius: 18px; background: rgba(2, 14, 13, .25); cursor: pointer; overflow: hidden; transition: border-color .2s, background-color .2s; }
.cr-drop:hover, .cr-drop:focus-within { border-color: var(--t1); background: rgba(2, 14, 13, .4); }
.cr-drop.small { min-height: 138px; }
.cr-drop input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
.cr-drop img { max-width: 100%; max-height: 220px; border-radius: 14px; }
.cr-drop.small img { max-height: 138px; }
.cr-drop.round img { width: 112px; height: 112px; border-radius: 50%; object-fit: cover; }
.cr-drop.has { border-style: solid; border-color: rgba(169, 233, 201, .5); }
.cr-drop-t { display: grid; justify-items: center; gap: 4px; padding: 16px; text-align: center; color: var(--t1); }
.cr-drop-t b { font-weight: 500; font-size: var(--fs-small); }
.cr-drop-t :deep(.icon) { width: 18px; height: 18px; margin-bottom: 4px; color: var(--t3); }
.cr-drop-t small { max-width: 34ch; color: var(--t3); font-size: var(--fs-small); line-height: var(--lh-small); text-wrap: balance; }
.cr-files { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.cr-trait { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto; gap: 8px; align-items: center; margin-bottom: 8px; }
.cr-add { justify-self: start; margin-left: 0; }
.cr-set { display: grid; gap: 14px; padding: 18px 20px; border-radius: 18px; background: var(--fill); }
.cr-set-sum { display: flex; flex-wrap: wrap; gap: 6px 20px; color: var(--t2); font-size: var(--fs-small); }
.cr-set-sum b { color: var(--t1); font-weight: 500; font-variant-numeric: tabular-nums; }
.cr-set-sum .bad, .cr-set-sum .bad b { color: var(--bad); }
.cr-set-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px 20px; margin: 0; padding: 14px 0 0; border-top: 1px solid var(--hair); list-style: none; font-size: var(--fs-small); }
.cr-set-list li { min-width: 0; }
.cr-set-list b { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.cr-set-list small { color: var(--t3); }
.cr-set-more { color: var(--t3); }

/* the panel that makes it */
.cr-side.long { align-self: start; position: sticky; top: 92px; }
.cr-prev { display: flex; align-items: center; gap: 20px; min-height: 92px; }
.cr-prev-w { display: grid; gap: 5px; min-width: 0; }
.cr-prev-t { font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); overflow-wrap: anywhere; }
.cr-prev-s { color: var(--t2); font-size: var(--fs-small); line-height: var(--lh-small); overflow-wrap: anywhere; }
.cr-coin { flex: none; display: grid; place-items: center; width: 84px; height: 84px; overflow: hidden; border-radius: 50%; }
.cr-coin img { width: 100%; height: 100%; object-fit: cover; }
.cr-coin b, .cr-stack b { padding: 3px 8px; border-radius: 8px; background: rgba(4, 30, 27, .6); color: #fff; font: 500 var(--fs-small) var(--display); }
.cr-stack { flex: none; position: relative; width: 84px; height: 84px; margin: 0 8px 0 4px; }
.cr-stack i { position: absolute; inset: 0; overflow: hidden; border-radius: 18px; background: #dfe7d8; }
.cr-stack i:nth-child(1) { transform: translate(9px, -7px); background: #e9efe2; }
.cr-stack i:nth-child(2) { transform: translate(4.5px, -3.5px); }
.cr-stack i:nth-child(3) { display: grid; place-items: center; }
.cr-stack img { width: 100%; height: 100%; object-fit: cover; }
.cr-nft { flex: none; display: grid; place-items: center; width: 92px; height: 92px; overflow: hidden; border-radius: 18px; background: #e6ece0; color: #7d8e86; }
.cr-nft img { width: 100%; height: 100%; object-fit: cover; }
.cr-nft :deep(.icon) { width: 26px; height: 26px; }
.cr-when { display: grid; gap: 8px; width: 100%; }
.cr-when svg { display: block; width: 100%; height: 74px; overflow: visible; }
.cr-when .a { fill: #dfe9d6; }
.cr-when .l { fill: none; stroke: #0c5f5a; stroke-width: 2; stroke-linejoin: round; vector-effect: non-scaling-stroke; }
.cr-when .x { display: flex; justify-content: space-between; gap: 12px; padding-top: 8px; border-top: 1px solid var(--hair); font: 500 var(--fs-mono)/var(--lh-mono) var(--mono); color: var(--t3); }
.cr-when .x span:last-child { text-align: right; }
.cr-prev.lock { display: grid; gap: 18px; }
.cr-problems { display: grid; gap: 0; margin: 0; padding: 4px 18px; border-radius: 16px; background: #f3ecd9; color: #6d4d08; list-style: none; font-size: var(--fs-small); line-height: var(--lh-small); }
.cr-problems li { padding: 9px 0; }
.cr-problems li + li { border-top: 1px solid rgba(109, 77, 8, .14); }
.pg-msg.cr-err { background: var(--bad-soft); color: var(--bad); }

/* made */
.cr-done { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 18px 30px; align-items: center; padding: 28px 30px; }
.cr-done h3 { margin: 0 0 8px; font: 500 var(--fs-h3)/var(--lh-h3) var(--display); letter-spacing: var(--ls-h3); }
.cr-done p { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; margin: 0; color: var(--t2); font-size: var(--fs-small); }
.cr-done .mono { overflow-wrap: anywhere; }
.cr-done-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 14px; }
.cr-done-b { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; }

.cr-list { margin: 0; padding: 0; list-style: none; }
.cr-list li { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 14px; align-items: center; padding: 15px 24px; border-top: 1px solid var(--hair); }
.cr-list li:first-child { border-top: 0; }
.cr-list-t { display: grid; gap: 2px; min-width: 0; }
.cr-list-t b { font-weight: 500; font-size: var(--fs-body); overflow-wrap: anywhere; }
.cr-list-t small { color: var(--t3); font-size: var(--fs-small); }
.cr-list-b { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; }

@media (max-width: 1020px) {
  .cr-kinds { grid-template-columns: minmax(0, 1fr); }
  .cr-kind { display: grid; grid-template-columns: 190px minmax(0, 1fr); gap: 0 20px; padding: 15px 54px 15px 24px; }
  .cr-kind .p { grid-column: 2; grid-row: 1 / span 2; align-self: center; margin: 0; }
  .cr-kind b { padding: 0; }
  .cr-kind::after { top: 50%; right: 24px; margin-top: -9px; }
  .cr-side.long { position: static; }
}
@media (max-width: 720px) {
  .cr-kind { grid-template-columns: minmax(0, 1fr); padding: 13px 50px 14px 18px; }
  .cr-kind .p { display: none; }
  .cr-kind.on .p { display: block; grid-column: 1; grid-row: auto; margin-top: 7px; }
  .cr-kind b { font-size: var(--fs-h3); }
  .cr-kind::after { right: 18px; }
  .cr-row, .cr-row.three, .cr-row.cr-cover, .cr-files, .cr-set-list { grid-template-columns: minmax(0, 1fr); }
  .cr-done { grid-template-columns: minmax(0, 1fr); padding: 22px 18px; }
  .cr-done h3 { font-size: var(--fs-h3); }
  .cr-done-b { justify-content: flex-start; }
  .cr-list li { grid-template-columns: minmax(0, 1fr); gap: 10px; padding: 14px 18px; }
  .cr-list-b { justify-content: flex-start; }
}
</style>
