<p align="center">
  <a href="https://explorer.oys.bio"><img src=".github/assets/oysbio-explorer-github-banner.jpg" alt="OysBio Explorer: every block, open to read. Run the explorer yourself." width="100%"></a>
</p>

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

**OysBio Explorer** is the block explorer of **OYS BIO CHAIN**: blocks, transactions, accounts, tokens, NFTs,
validators, Safe finality and contract verification, with a public API and live updates. It is the code that runs
[explorer.oys.bio](https://explorer.oys.bio) (Mainnet, chain ID `69797`) and
[explorer-testnet.oys.bio](https://explorer-testnet.oys.bio) (Testnet, chain ID `69798`). Point it at your own
OysBio node and you have your own copy, indexed from block 0.

## What it shows

| Area | What you get |
| :-- | :-- |
| **Chain** | Blocks with the validator that sealed them, transactions with decoded calls and logs, internal transactions, and whether a block is Safe yet |
| **Accounts and tokens** | Balances, transfers, holders and supply for ERC-20, ERC-721 and ERC-1155; ENS names; token permissions you can revoke |
| **Contracts** | Verification from Solidity sources or Foundry and Hardhat build info (`paris`, `shanghai`, `cancun`), read and write tabs, a Sourcify-compatible API |
| **Network** | Validators online and in turn, block time, base fee, fees to the fee vault, supply, daily charts |
| **Tools** | Multi-Send, Safe multisig, governance (timelock), and on the Testnet the faucet |
| **API** | REST endpoints for every page and new blocks as Server-Sent Events; see the [API documentation](https://docs.oys.bio/api) or use [`@oysbio/sdk`](https://github.com/OYSBIOCHAIN/OYS-BIO-SDK) |

## Requirements

- **Node.js 22.13 or later** (the index uses the built-in `node:sqlite`).
- **An OysBio node** for the network you index, with its HTTP RPC open to the explorer (`eth`, `net`, `web3`,
  `txpool`, `clique`). Download it from the [node releases](https://github.com/OYSBIOCHAIN/OYS-BIO-CHAIN/releases).
  Run it with `--gcmode archive` if the explorer should show balances at older blocks. For internal transactions the
  explorer also reads the node's IPC socket (`debug_traceBlockByNumber`); without it, everything else still works.
- A little disk: the Mainnet index was about 120 MB on 1 December 2026, and it grows with the chain.

## Install

```bash
git clone https://github.com/OYSBIOCHAIN/OYS-BIO-Explorer.git
cd OYS-BIO-Explorer
npm ci --prefix explorer
npm ci --prefix explorer/web
npm run build --prefix explorer/web
```

## Run

```bash
NETWORK=mainnet RPC_URL=http://127.0.0.1:8545 IPC_PATH=/path/to/your/node/geth.ipc \
  node --no-warnings explorer/server.js
```

The explorer listens on `http://127.0.0.1:4000` (Mainnet) or `:4001` (Testnet) and indexes from block 0. The first
pass takes a while; after that it follows the chain within a block. Both networks in one process:

```bash
NETWORKS=mainnet,testnet RPC_URL_MAINNET=http://127.0.0.1:8545 RPC_URL_TESTNET=http://127.0.0.1:9545 \
  node --no-warnings explorer/server.js
```

## Settings

Every setting is an environment variable. With several networks, add `_MAINNET` or `_TESTNET` to the per-network
ones.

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

No key is needed to browse or verify. Services that sign (the Testnet faucet and the relayers) start only when their
key folders exist, and are meant for OysBio's own servers.

## Production

Put a reverse proxy with HTTPS in front (nginx or Caddy), forward it to the explorer's port, and set
`TRUST_PROXY=1`. Keep the node's RPC and IPC on `127.0.0.1`. A systemd unit keeps it running:

```ini
[Service]
WorkingDirectory=/opt/oysbio-explorer
Environment=NETWORK=mainnet RPC_URL=http://127.0.0.1:8545 TRUST_PROXY=1
ExecStart=/usr/bin/node --no-warnings explorer/server.js
Restart=always
User=oysbio-explorer
```

The index lives in `explorer/data/<network>/`. It can always be rebuilt from the chain: stop the explorer, remove the
folder, start it again.

## Repository

| Path | Content |
| :-- | :-- |
| [`explorer/server.js`](explorer/server.js) | The server: indexer, REST API, live updates and the web app |
| [`explorer/lib/`](explorer/lib) | Verification, tokens, validators, supply, ENS, Multi-Send, multisig, governance and the other API modules |
| [`explorer/web/`](explorer/web) | The web app (Vue 3, Vite); `npm run build` writes it to `explorer/web/dist` |
| [`explorer/test/`](explorer/test) | Unit tests: `npm test --prefix explorer` (no node or network needed) |
| [`chain/`](chain) | Genesis, network settings, validators and official contracts of Mainnet and Testnet, read at start. Do not edit them for the public networks |

## License and security

MIT, see [LICENSE](LICENSE). The OYS BIO CHAIN name and logo are trademarks of OysBio and are not covered by the MIT
licence. Please report security problems privately, as the
[security policy](https://github.com/OYSBIOCHAIN/OYS-BIO-CHAIN/blob/main/SECURITY.md) describes, not in a public issue.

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
