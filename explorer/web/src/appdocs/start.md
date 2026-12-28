# Getting started

OysBio App is where you use {{NAME}} with your own wallet: create tokens and NFTs, stake, mine, run a
multisig and pay many people at once. Every action is a transaction you sign in your wallet. The app
never holds your keys and never moves coins on its own.

The exchange (Trade, Swap, Bridge, Liquidity) has its own site, `dex.oys.bio`, and the NFT market is at
`nft.oys.bio`. Both work with the same wallet and open before you connect it.

## 1. Get a wallet

Any EVM browser wallet works: the OysBio Wallet (from the Chrome Web Store, through `wallet.oys.bio`), MetaMask, Rabby and others. On a phone, open
`app.oys.bio` inside your wallet app's own browser.

> **Keep your recovery phrase offline.** Write it on paper. Nobody from OysBio will ever ask for it,
> and no page of the app has a field for it.

## 2. Add {{NAME}} to the wallet

On the home page press **Add {{NAME}} to your wallet**, or add it by hand:

| Setting | Value |
|---|---|
| Network name | {{NAME}} |
| Chain ID | {{CHAIN_ID}} |
| Currency symbol | {{SYMBOL}} |
| RPC address | {{RPC_URL}} |
| Block explorer | {{EXPLORER}} |

When an app needs a different network than the one your wallet is on, it asks the wallet to switch.

## 3. Connect

The apps open once a wallet is connected. Press **Connect wallet** on the home page or in the top bar
and approve in the wallet. Connecting only shares your address with the page: it signs nothing and
costs no fee.

To leave, open the account menu at the top right and choose **Disconnect**. The page then stays
disconnected until you connect again, even after a reload.

## 4. Mainnet and testnet

The switch next to the logo moves between the two networks.

- **Mainnet** (real {{BASE_SYMBOL}}). Some programs open at Network Launch; each page says when.
- **Testnet** (`app.oys.bio/testnet/`): the same apps with test coins that have no value. Get test
  coins from the [faucet](testnet) and try everything there first.

## 5. Fees

Each transaction pays a small network fee in the network's coin. Fees on {{NAME}} are a fraction of a
cent. Pages that need several transactions (a token lock, a large NFT set) tell you how many before you
start.

## Where to next

- [Create a token, meme coin, NFT or lock](create)
- [Stake & earn](earn) and [Validator staking](staking)
- [Mining](mining)
- [Chat](chat): messages only the receiver and you can read
- [Names](/names): a short name for your wallet, such as yourname; the first one is free and needs no coins
- Mail at `email.oys.bio`, on mainnet: an email address for your wallet, such as yourname@oys.bio, made from one of your names. Letters between OysBio mailboxes are locked for your wallet
- [Multisig](multisig) and [Multi-Send](multisend)
- [Payments](payments): ask for an amount with a QR code or a link
- [Swap, pools, NFT market and bridge](dex)
- [Token approvals](/revoke): see which contracts may spend your tokens, and take a permission back
- [Safety](safety): what you sign, and how to spot fakes
- Run a node or become a validator: [docs.oys.bio](https://docs.oys.bio/run-a-node) and [how to apply](https://oys.bio/validator-application)
