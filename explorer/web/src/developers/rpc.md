# JSON-RPC

No account or key is needed. OysBio nodes speak standard Ethereum JSON-RPC. The public endpoints run behind the OysBio RPC gateway, which allows read and send methods and refuses anything that could reach node keys or node administration.

| | {{NAME}} |
|---|---|
| HTTPS | `{{RPC_URL}}` |
| WebSocket | `{{WS_URL}}` |
| With an API key | `{{RPC_URL}}/v1/<key>` or header `X-API-Key: <key>` |
| Chain ID | `{{CHAIN_ID}}` (`{{CHAIN_ID_HEX}}`) |

```bash
curl -s {{RPC_URL}} -H 'content-type: application/json' \
  --data '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}'
```

## Methods

| Group | Methods |
|---|---|
| Chain and fees | `eth_chainId`, `net_version`, `eth_blockNumber`, `eth_syncing`, `eth_gasPrice`, `eth_maxPriorityFeePerGas`, `eth_feeHistory` |
| State | `eth_getBalance`, `eth_getCode`, `eth_getStorageAt`, `eth_getTransactionCount`, `eth_getProof`, `eth_call`, `eth_estimateGas`, `eth_createAccessList` (any block: the nodes are archive nodes) |
| Blocks and transactions | `eth_getBlockByNumber`, `eth_getBlockByHash`, `eth_getBlockReceipts`, `eth_getTransactionByHash`, `eth_getTransactionReceipt`, the `...ByBlock...AndIndex` and `...Count...` variants |
| Sending | `eth_sendRawTransaction` |
| Hybrid accounts | `oys_pqAccount` (address, block): whether an account signs with two keys, see [SDK](sdk#hybrid-accounts) |
| Logs and filters | `eth_getLogs`, `eth_newFilter`, `eth_newBlockFilter`, `eth_newPendingTransactionFilter`, `eth_getFilterChanges`, `eth_getFilterLogs`, `eth_uninstallFilter` |
| Subscriptions (WebSocket) | `eth_subscribe` (`newHeads`, `logs`, `newPendingTransactions`), `eth_unsubscribe` |
| Other | `web3_clientVersion` (the public RPC answers `Geth/OysBio`, without the build), `web3_sha3`, `net_listening`, `txpool_status`; `net_peerCount` is on the private RPC |

Refused on public RPC: `personal_*`, `admin_*`, `miner_*`, `engine_*`, `clique_*`, `eth_sign*`, `eth_sendTransaction`, `eth_signTransaction`, `debug_*`, `txpool_content`. Tracing (`debug_trace*`) and pool contents are on the private RPC for partners with an API key. The validators are on the explorer's [Validators](/validators) page; every block header names the validator that sealed it.

### Block tags

`latest`, `earliest`, `pending` and **`safe`**. `safe` is the newest final block: a quorum of the validators (every validator up to three, three of four or five, more than half from six on; when a validator is offline and that quorum is out of reach, after about two minutes the validators that still seal, as long as they are more than half of all) sealed it or built on it, twice, and the node refuses any reorganisation below it. `finalized` gives the same block from node 1.5.1 on; `safe` is the tag to use.

The newest (`latest`) block can occasionally be replaced by a different block at the same height (a one-block reorganisation; the transactions in it return to the pool and are mined in the next block). Exchanges, bridges, payment systems and other integrations should read with the `safe` tag, or wait at least 6 confirmations, before they treat a transfer as final. The reason is on [How a block becomes final](https://docs.oys.bio/how-it-works#finality).

```bash
curl -s {{RPC_URL}} -H 'content-type: application/json' \
  --data '{"jsonrpc":"2.0","id":1,"method":"eth_getBlockByNumber","params":["safe",false]}'
```

### Market prices

Two OysBio methods answer prices straight from the gateway, without a node:

| Method | Params | Returns |
|---|---|---|
| `oys_getPrices` | `[currency?]` | every coin: `{ currency, source, updatedAt, stale, prices: { oys, btc, eth, sol, bnb, avax, cc, dai, doge, hype, link, usdc, usdt, wbtc, xrp } }` |
| `oys_getPrice` | `[symbol, currency?]` | one coin: `{ symbol, currency, price, usd, change24h, change7d, source, updatedAt, stale }` |

`currency` is `usd` (default), `eur`, `sgd`, `myr`, `jpy`, `gbp`, `aud`, `cny` or `krw`. The symbol is case-insensitive. Market prices come from CoinGecko, and from Coinbase and Binance when CoinGecko is unavailable. They are refreshed about once a minute. `stale: true` means no source answered for five minutes. On Mainnet, OYS shows the OysBio reference price with `"reference": true` until an OysBio DeFi pool with a listed stablecoin and real depth prices it. After that it shows the pool price with `"reference": false`.

```bash
curl -s {{RPC_URL}} -H 'content-type: application/json' \
  --data '{"jsonrpc":"2.0","id":1,"method":"oys_getPrice","params":["btc","eur"]}'
```

These prices are for display only. They are not an on-chain oracle: a contract cannot read them, and nothing should settle value on them. On WebSocket, send each price call as its own message, not in a batch.

### Private transactions

[Private transactions](https://docs.oys.bio/private-transactions) have an HTTP API of their own on both networks, not JSON-RPC methods. The methods of their first version on the Testnet (`oys_privateInfo` and others) only serve its old histories.

## Limits

| | Without a key | With an API key |
|---|---|---|
| Requests | 50 credits per second per IP, bursts of 200 | per key: standard 200, partner 1,000, internal 5,000 credits per second |
| Cost | 1 credit; `eth_call`, `eth_estimateGas`, `eth_sendRawTransaction` 5; `eth_getLogs`, `eth_getBlockReceipts`, `eth_getProof` 10 | same |
| Batch | 50 calls | 100 / 500 / 1,000 |
| Request size | 256 KB at the gateway, 512 KB at the proxy | up to 8 MB |
| `eth_getLogs` | 5,000 blocks per call | same |
| Response | 10 MB | same |
| WebSocket | 10 connections per IP, 25 subscriptions each, 256 KB messages, closed after 10 idle minutes | more connections per tier |
| `eth_call` gas cap | 50,000,000 | same |

API keys are issued by the OysBio team to partners who need more.

## Privacy

The public RPC runs on OysBio's own nodes behind a gateway, with Cloudflare in front.

- Request bodies, wallet addresses and transaction parameters are not logged.
- The gateway records, for each request, the method names, size, status and timing, with a salted hash of the client IP instead of the IP itself.
- The web server in front of the gateway records the client IP for rate limiting and abuse protection.
- Both logs are deleted after 14 days. Nothing is sold or shared, and no third-party analytics run on the RPC.

Transactions you send are public once they are on chain.

## Errors

| Code / HTTP | Meaning | What to do |
|---|---|---|
| `-32601` | Method not available on this RPC (`data` says why) | Use another method, or sign locally and use `eth_sendRawTransaction` |
| `-32005`, HTTP 429 | Rate limit exceeded (`retry-after` header) | Back off and retry; batch reads; ask for an API key |
| `-32005` "block range too large" | `eth_getLogs` over more than 5,000 blocks | Page through the range |
| `-32005` "response too large" | Answer over 10 MB | Narrow the request |
| `-32600` "batch too large", HTTP 413 | Too many calls in one batch, or request too large | Split the batch or the call |
| `-32001`, HTTP 401/403 | Unknown or revoked API key, or a key without the needed scope | Check the key |
| HTTP 403 `-32005` "temporarily blocked" | This IP sent too many rejected requests | Wait 10 minutes; respect the rate limit |
| HTTP 503 | No healthy node behind this endpoint | Retry after a few seconds; with your own node, add it as a fallback (below) |
| `max priority fee per gas higher than max fee per gas`, `transaction underpriced` | Fee fields | Let the library estimate fees, or set a tip of at least 1 gwei |

## Endpoints and a fallback

Mainnet has two public endpoints, `rpc.oys.bio` and `rpc2.oys.bio`, with the same methods and limits; the Testnet has one, `testnet-rpc.oys.bio`. Wallets added from the explorer get every endpoint of the network, and the SDK chains carry them (`rpcUrls.default.http`). If you [run your own node](https://docs.oys.bio/run-a-node), put it first and keep the public endpoints as fallbacks:

```js
import { createPublicClient, fallback, http } from 'viem';
import { oysbioTestnet } from '@oysbio/sdk';

const client = createPublicClient({
  chain: oysbioTestnet,
  transport: fallback([http('http://127.0.0.1:9545'), ...oysbioTestnet.rpcUrls.default.http.map((u) => http(u))]),
});
```
