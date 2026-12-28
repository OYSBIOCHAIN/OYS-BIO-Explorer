# SDK: @oysbio/sdk

A small JavaScript library on top of [viem](https://viem.sh): OysBio chain definitions, a typed client for the [explorer API](api), helpers for Safe finality, wallets, the faucet and contract verification, and the logic behind the explorer's Multi-Send and multisig pages. It runs in browsers and Node 20+.

## Install

```bash
npm install @oysbio/sdk viem
```

The package is [@oysbio/sdk on npm](https://www.npmjs.com/package/@oysbio/sdk), and its source is [OYS-BIO-SDK on GitHub](https://github.com/OYSBIOCHAIN/OYS-BIO-SDK). `viem` 2.58.10 or newer is a peer dependency.

Use viem 2.58.10 or later: earlier releases bring `ws` 8.21.0, which has a published advisory. With one of those, add `"overrides": { "ws": "8.23.1" }` to your own `package.json`.

## Chains

```js
import { oysbio, oysbioTestnet, oysbioChain } from '@oysbio/sdk';
import { createPublicClient, http } from 'viem';

const client = createPublicClient({ chain: oysbioTestnet, transport: http() });   // public endpoints
const local = oysbioChain('{{NETWORK}}', { rpcUrl: '{{RPC_URL}}' });                 // your own node or endpoint
```

`oysbio` (69797) and `oysbioTestnet` (69798) carry the public RPC endpoint, the WebSocket URL and the explorer with its API URL. `EVM_VERSION` is `"paris"` (the default target of the templates); `EVM_VERSIONS` lists the targets that run (`paris`, `shanghai`, `cancun`, see [Deploying contracts](deploy)). `BLOCK_TIME_SECONDS` is 3.

`contractsOf(oysbio)` gives the OysBio contracts of a network: `woys`, `swapFactory`, `swapRouter`, `nftMarket` and `multiSend`. They are pinned in the SDK, so a program need not trust an address from an API. The chains carry Multicall3, so `client.multicall()` works without a setting.

`preflight(client, call)` checks a call before you send it: it throws when the node is on another chain, or when the contract address holds no code.

## Prices

```js
import { getPrice, getPrices } from '@oysbio/sdk';

const btc = await getPrice(client, 'btc', { currency: 'eur' });   // { price, usd, change24h, change7d, source, stale, … }
const all = await getPrices(client);                              // { currency: 'usd', prices: { oys, btc, eth, sol, bnb, … } }
```

For display only, not an oracle. What the fields mean: [Market prices](rpc#market-prices).

## Finality

```js
import { waitForSafe, getSafeBlock, isSafe } from '@oysbio/sdk';

const hash = await wallet.sendTransaction({ to, value });
const receipt = await waitForSafe(client, { hash, onStatus: (s) => console.log(s) });  // 'included', then 'safe'
const safe = await getSafeBlock(client);                                               // { number, hash, timestamp }
```

`waitForSafe` throws if the transaction reverted, left the canonical chain, or was not Safe in time (default 180 s). A block is usually Safe a few seconds after it is sealed.

## Explorer API

```js
import { createExplorerClient } from '@oysbio/sdk';

const explorer = createExplorerClient({ chain: oysbioTestnet });   // or { apiUrl: '{{API}}' }
const tx = await explorer.tx(hash);              // tx.finality.safe
const acct = await explorer.address('0x…', { tab: 'transfers' });
const holders = await explorer.token(tokenAddress, { tab: 'holders' });
await explorer.requestFaucet('0xYourAddress');   // testnet
const pools = await explorer.swap();             // OysBio DeFi pools and tokens
const es = new EventSource(explorer.liveUrl);    // new blocks (Server-Sent Events)
```

Every endpoint of the [API](api) has a method (`validatorPerformance`, `swapTrades`, `marketHeld`, `marketItems`, `bridgeMessage`, `intentsQuote`, `miningSubmit`, `privacyRelay` and so on); `explorer.request(path, { query })` reaches any other. Errors throw `ExplorerError` with `status` and the server's message. Pass `apiKey` (or set `OYSBIO_API_KEY`) for the higher rate limit.

## NFT market

```js
import { marketOf, getListing, listCalls, buyCall, minProceeds } from '@oysbio/sdk/market';
import { parseEther } from 'viem';

const market = marketOf(oysbioTestnet);
const [setPrice, approve] = listCalls({ market, collection, tokenId: 7, price: parseEther('12.5') });   // send in this order

const listing = await getListing(client, { collection, tokenId: 7 });   // { seller, price, expires, listingId, maxFeeBps, maxRoyaltyBps, live } or null
if (listing?.live) await wallet.sendTransaction(buyCall({ market, collection, tokenId: 7, listingId: listing.listingId, price: listing.price }));
```

Each function returns a plain call (`{ to, value, data, chainId }`) that your wallet sends; the SDK signs nothing. A purchase names the listing you read (`listingId`, needed since 0.5.0): if the seller has changed it since, the sale reverts and you keep your payment. `minProceeds(listing)` is the least the seller receives, because a listing keeps the fee and the royalty of the moment it was made. `cancelCall` and `withdrawCall` work even while the market is paused. The rules of the market are under [OysBio DeFi in the API reference](api).

## Names

```js
import { resolve, reverse, available } from '@oysbio/sdk/names';

await resolve(client, 'yourname');     // '0x…', or null when nobody holds it
await reverse(client, '0x1234…');      // the primary name of an address, or null
await available(client, 'yourname');   // true when it can be registered now
```

Read only: it asks the Names contract of the client's network and signs nothing. `info(client, name)` adds the kind and the expiry of a name. Show the address beside the name before you send. How names work: [docs.oys.bio/names](https://docs.oys.bio/names).

## Hybrid accounts

An account may add a post-quantum key (ML-DSA-44) to its usual one; it then sends transactions of type `0x50` that carry both signatures. Active on both networks: the Testnet since block 920,000, the Mainnet since block 840,000. Other accounts do not change.

```js
import { withPQ, readPQAccount } from '@oysbio/sdk/pq';

const pq = createPublicClient({ chain: withPQ(oysbioTestnet), transport: http() });   // names type 0x50 'oysbioPQ' in blocks and receipts
const a = await readPQAccount(pq, '0x1234…');                                         // { supported, active, enrolled, keyHash, … }
```

**`ecrecover` gives nothing for such an address.** A contract or a server that checks a signed message of the account has to take a direct transaction from it instead (for example `approve`, or a Safe's `approveHash`). The keys and the signing stay in the wallet. More: [Hybrid accounts](https://docs.oys.bio/how-it-works#hybrid-accounts).

## Private transfers

From version 0.4.0 on.

```js
import { getPrivateStatus, hasPrivateAddress, privateDepositCall, privatePageOf } from '@oysbio/sdk/private';

const status = await getPrivateStatus(oysbio);   // { open, offered, state, paused, vault, deposits: { until, least, most, held, room } }
if (await hasPrivateAddress(oysbio, account)) {
  // an ordinary, public transaction: the coins become the private balance of the wallet that sends them
  await wallet.sendTransaction(privateDepositCall(oysbio, parseEther('5'), status));
} else console.log('Open your private balance once first:', privatePageOf(oysbio));
```

[Private transfers](https://docs.oys.bio/private-transactions) are an optional service next to the chain: open on the Testnet, and a limited trial on the Mainnet that is audited internally (an external audit will be commissioned once funding is available), not offered in every country, and without a fixed end (it is announced on oys.bio/announcements before deposits stop). The module reads the state and the limits, looks whether an address can be paid privately, and builds a deposit. `privateDepositCall` refuses an amount that the vault would refuse. Sending and withdrawing need a proof and the keys of the owner, so they happen in the OysBio App. `getVaultRules(client)` reads the rules of the Mainnet vault from its contract.

## Wallets

```js
import { addOrSwitchChain, watchToken, oysbioTestnet } from '@oysbio/sdk';

await addOrSwitchChain(window.ethereum, oysbioTestnet);   // 'switched' or 'added'
await watchToken(window.ethereum, { address, symbol: 'tUSD', decimals: 6 });
```

`addOrSwitchChain` adds the network when the wallet does not know it, and connects first when the wallet lets only connected sites change the network (code 4100, as OysBio Wallet does). See [Wallet integration](wallets) for complete examples.

## Contract verification (Node)

```js
import { createExplorerClient, verifyContract } from '@oysbio/sdk/node';
import { privateKeyToAccount } from 'viem/accounts';

await verifyContract({
  explorer: createExplorerClient({ chain: oysbioTestnet }),
  account: privateKeyToAccount(process.env.OYSBIO_VERIFY_KEY),   // a fresh key that holds nothing: it only signs in
  address: '0x…', contract: 'src/MyToken.sol:MyToken', buildInfoDir: 'out/build-info',
});
```

It reads Foundry build info (`build_info = true` in `foundry.toml`, as in the template) and Hardhat build info. A contract that is already verified with an exact match counts as done; a partial match stays an error.

## Command line

```bash
oysbio chain     --network testnet                       # chain ID, endpoints, wallet_addEthereumChain parameters
oysbio faucet    0xYourAddress                           # testnet coins
oysbio safe-block --network testnet                      # newest final block
oysbio wait-safe 0xTxHash                                # waits until the transaction is final
oysbio verify    0xContract src/MyToken.sol:MyToken --build-info out/build-info
oysbio version
```

Run it with `npx oysbio …` in a project that has the package, or install it globally (`npm install -g @oysbio/sdk viem`).

Options: `--network mainnet|testnet` (default testnet), `--rpc <url>`, `--explorer <explorer root>`; or `OYSBIO_NETWORK`, `OYSBIO_RPC_URL`, `OYSBIO_EXPLORER_URL`. `verify` reads the key from `OYSBIO_VERIFY_KEY`: use a fresh key that holds nothing, because it only signs in to the explorer.

## Multi-Send, multisig and governance

```js
import { planBatches, callFor, checkReceipt } from '@oysbio/sdk/multisend';
import { createSafeCall, safeTxTypedData, packSignatures, execCall, templates } from '@oysbio/sdk/multisig';
import { scheduleTx, executeTx, operationId, actions } from '@oysbio/sdk/governance';
```

The same code the explorer's [Multi-Send](/multisend), [Multisig](/multisig) and [Governance](/governance) pages use: batching transfers by real gas, creating Safes at a predictable address, building the EIP-712 `SafeTx` for owners to sign, the `execTransaction` call, and timelock operations. Each sub-path has TypeScript declarations.
