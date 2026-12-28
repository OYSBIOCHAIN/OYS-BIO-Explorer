<p align="center">
  <a href="https://explorer.oys.bio"><img src=".github/assets/oysbio-explorer-github-banner.jpg" alt="OysBio Explorer: every block, open to read. Run the explorer yourself." width="100%"></a>
</p>

<h3 align="center">$OYS - Powering a healthier world</h3>

<p align="center">
  <a href="https://explorer.oys.bio"><img src=".github/assets/pill-openexplorer.png" alt="Open the explorer" height="40"></a>&nbsp;
  <a href="https://explorer-testnet.oys.bio"><img src=".github/assets/pill-testnet.png" alt="Testnet explorer" height="40"></a>&nbsp;
  <a href="https://docs.oys.bio/api"><img src=".github/assets/pill-api.png" alt="Explorer API" height="40"></a>&nbsp;
  <a href="https://github.com/OYSBIOCHAIN/OYS-BIO-CHAIN"><img src=".github/assets/pill-chainrepo.png" alt="OYS-BIO-CHAIN" height="40"></a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-22.13%2B-0c5f5a" alt="Node.js 22.13 or later">
  <img src="https://img.shields.io/badge/web-Vue%203%20%C2%B7%20Vite-0c5f5a" alt="Vue 3 and Vite">
  <img src="https://img.shields.io/badge/index-node%3Asqlite-072e2b" alt="Index in node:sqlite">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0c5f5a" alt="License: MIT"></a>
</p>

<br>

<p align="center">
  <b>The block explorer of OYS BIO CHAIN.</b><br>
  The code behind <a href="https://explorer.oys.bio">explorer.oys.bio</a> and <a href="https://explorer-testnet.oys.bio">explorer-testnet.oys.bio</a>.
  Point it at your own OysBio node and you have your own copy, indexed from block 0.
</p>

<table align="center">
  <tr>
    <td align="center"><sub>MAINNET</sub><br><b><code>69797</code></b></td>
    <td align="center"><sub>TESTNET</sub><br><b><code>69798</code></b></td>
    <td align="center"><sub>BLOCK TIME</sub><br><b>3 s</b></td>
    <td align="center"><sub>FINALITY</sub><br><b>Safe badge on every block</b></td>
    <td align="center"><sub>INDEX</sub><br><b>One SQLite file</b></td>
    <td align="center"><sub>KEYS NEEDED</sub><br><b>None</b></td>
  </tr>
</table>

<br>

<p align="center">
  <a href="https://explorer.oys.bio"><img src=".github/assets/oysbio-explorer-screens.jpg" alt="OysBio Explorer screens: the home page with the latest blocks, the validators page, a verified contract and a transaction with its Safe badge" width="100%"></a>
</p>

## What it shows

<table>
  <tr>
    <td width="33%" valign="top">
      <b>Blocks and transactions</b><br>
      <sub>The validator that sealed each block and whether it is Safe yet. Decoded calls and logs, internal transactions, fees to the fee vault.</sub>
    </td>
    <td width="33%" valign="top">
      <b>Accounts and tokens</b><br>
      <sub>Balances, transfers, holders and supply for ERC-20, ERC-721 and ERC-1155. ENS names. Token permissions, and revoking them.</sub>
    </td>
    <td width="33%" valign="top">
      <b>Verified contracts</b><br>
      <sub>Verification from Solidity sources or Foundry and Hardhat build info (<code>paris</code>, <code>shanghai</code>, <code>cancun</code>). Read and write tabs. A Sourcify-compatible API.</sub>
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <b>Validators and network</b><br>
      <sub>Who is online and in turn, uptime, sealed blocks, block time, base fee, supply and daily charts.</sub>
    </td>
    <td width="33%" valign="top">
      <b>Tools</b><br>
      <sub>OysBio Chat with a Messages tab on every address, wallet names (OysBio Names), Multi-Send, Safe multisig and governance (timelock). On the Testnet, the faucet.</sub>
    </td>
    <td width="33%" valign="top">
      <b>API and live data</b><br>
      <sub>REST endpoints behind every page, new blocks as Server-Sent Events. See the <a href="https://docs.oys.bio/api">API docs</a> or use <a href="https://github.com/OYSBIOCHAIN/OYS-BIO-SDK"><code>@oysbio/sdk</code></a>.</sub>
    </td>
  </tr>
</table>

## How it works

```mermaid
flowchart LR
  node["OysBio node<br/>HTTP RPC + IPC"] -->|blocks, receipts, traces| idx["explorer/server.js<br/>indexer"]
  idx --> db[("SQLite index<br/>explorer/data")]
  db --> api["REST API<br/>+ live events"]
  api --> web["Web app<br/>Vue 3"]
  api --> sdk["@oysbio/sdk<br/>and your apps"]
```

One Node.js process reads the chain from your node, keeps its own index in a single SQLite file, and serves the API
and the web app. The index can always be rebuilt from the chain. The same web app also serves
[app.oys.bio](https://app.oys.bio), [dex.oys.bio](https://dex.oys.bio) with the Bridge page, and
[nft.oys.bio](https://nft.oys.bio), when their host names are set (see Settings).

## Quick start

You need **Node.js 22.13 or later** and an **OysBio node** for the network you index (download it from
[docs.oys.bio/downloads](https://docs.oys.bio/downloads)).

> [!NOTE]
> No public seed node is listed yet, so a node outside the OysBio servers finds no peers. Import a daily
> [snapshot](https://docs.oys.bio/snapshots) into it: the explorer then indexes the chain up to that block, and follows new
> blocks once the node has a peer.

```bash
# 1. get the code and build the web app
git clone https://github.com/OYSBIOCHAIN/OYS-BIO-Explorer.git && cd OYS-BIO-Explorer
npm ci --prefix explorer && npm ci --prefix explorer/web && npm run build --prefix explorer/web

# 2. start it against your node
NETWORK=mainnet RPC_URL=http://127.0.0.1:8545 IPC_PATH=/path/to/your/node/geth.ipc \
  node --no-warnings explorer/server.js

# 3. open http://127.0.0.1:4000 (Testnet: 4001)
```

The first pass from block 0 takes a while; after that the explorer follows its node within a block. Both networks in
one process: `NETWORKS=mainnet,testnet RPC_URL_MAINNET=… RPC_URL_TESTNET=…`.

> [!TIP]
> Run the node with `--gcmode archive` if the explorer should show balances at older blocks. Without the IPC socket
> there are no internal transactions (`debug_traceBlockByNumber`); everything else still works. The Mainnet index
> was about 120 MB on 1 December 2026.

<details>
<summary><b>Settings</b> (environment variables)</summary>

<br>

With several networks, add `_MAINNET` or `_TESTNET` to the per-network ones.

| Variable | Default | Meaning |
| :-- | :-- | :-- |
| `NETWORK` / `NETWORKS` | every folder in `chain/` | Network(s) to index |
| `PORT`, `HOST` | `4000` / `4001`, `127.0.0.1` | Where the web server listens |
| `RPC_URL` | `http://127.0.0.1:<http port of network.json>` | The node's HTTP RPC (per network) |
| `IPC_PATH` | none | The node's IPC socket, for internal transactions (per network) |
| `PUBLIC_RPC_URL`, `PUBLIC_RPC_URLS` | `RPC_URL` | RPC address shown to visitors and used by "Add to wallet" (per network) |
| `TRACE` | on | `off` skips internal transaction traces |
| `TRUST_PROXY` | off | `1` when a reverse proxy in front sets `X-Forwarded-For` |
| `EXPLORER_URL` | none | The public address of this explorer, needed only with the hosts below |
| `APP_URL`, `NFT_URL`, `DEX_URL` | none | Serve the OysBio app, NFT market or DEX on their own host names from this process |
| `CALL_PER_CLIENT`, `CALL_TOTAL` | `4`, `16` | Contract calls (`/api/call`) that run at once, per client and per network |
| `CALL_MS_PER_MIN`, `CALL_TIMEOUT_MS` | `15000`, `10000` | Node time a client gets per minute, and when one call gives up, in milliseconds |
| `OYS_PRICE_TWAP_SECONDS` | `1800` (Mainnet), `0` (Testnet) | The OYS price from a pool is its average over this many seconds; `0` uses the current pool price |
| `CHAT_RELAY`, `CHAT_RELAY_KEY_DIR` | on, `keys/<network>/chat-relay` | `off` stops the relay of private chat messages; the folder of its key file and `password.txt` (per network) |

No key is needed to browse or verify. Services that sign (the Testnet faucet and the relayers) start only when their
key folders exist, and are meant for OysBio's own servers.

</details>

<details>
<summary><b>Production</b> (reverse proxy and systemd)</summary>

<br>

Put a reverse proxy with HTTPS in front (nginx or Caddy), forward it to the explorer's port, and set
`TRUST_PROXY=1`. Keep the node's RPC and IPC on `127.0.0.1`. A systemd unit keeps it running:

```ini
[Service]
WorkingDirectory=/opt/oysbio-explorer
Environment=NETWORK=mainnet RPC_URL=http://127.0.0.1:8545 TRUST_PROXY=1
ExecStart=/usr/bin/node --no-warnings explorer/server.js
Restart=always
OOMPolicy=continue
User=oysbio-explorer
```

To rebuild the index: stop the explorer, remove `explorer/data/<network>/`, start it again.

</details>

## Repository

| Path | Content |
| :-- | :-- |
| [`explorer/server.js`](explorer/server.js) | The server: indexer, REST API, live updates and the web app |
| [`explorer/lib/`](explorer/lib) | Verification, tokens, validators, supply, ENS, Multi-Send, multisig, governance and the other API modules |
| [`explorer/web/`](explorer/web) | The web app (Vue 3, Vite); `npm run build` writes it to `explorer/web/dist` |
| [`explorer/test/`](explorer/test) | Unit tests: `npm test --prefix explorer` (no node or network needed) |
| [`chain/`](chain) | Genesis, network settings, validators and official contracts of Mainnet and Testnet, read at start. Do not edit them for the public networks |

## License and security

MIT, see [LICENSE](LICENSE). The fonts in `explorer/web/public/fonts` are under the SIL Open Font License 1.1; its texts lie beside them. The OYS BIO CHAIN name and logo are trademarks of OysBio and are not covered by the MIT
licence. Please report security problems privately, as [SECURITY.md](SECURITY.md) describes, not in a public issue.

<br>

<p align="center">
  <a href="https://oys.bio">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset=".github/assets/oys-bio-chain-symbol-on-dark-256.png">
      <img src=".github/assets/oys-bio-chain-symbol-on-light-256.png" alt="OYS BIO CHAIN" width="64">
    </picture>
  </a>
  <br>
  <sub><a href="https://explorer.oys.bio">explorer.oys.bio</a> · <a href="https://oys.bio">oys.bio</a> · <a href="https://docs.oys.bio">docs.oys.bio</a></sub>
</p>
