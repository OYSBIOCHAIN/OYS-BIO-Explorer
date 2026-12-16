# Questions

**Do I need {{SYMBOL}} to use the apps?**
Yes, for network fees, which are a fraction of a cent. Mining is the exception: the relayer sends
solutions for you.

**Why do the apps need a connected wallet?**
Every app works with your address and your signature. The docs, the team page and the home page are
open to everyone.

**Which wallets work?**
Any EVM browser wallet: OysBio Wallet, MetaMask, Rabby and others. On a phone, use your wallet app's
built-in browser.

**I connected the wrong account. How do I switch?**
Switch the account in your wallet; the app follows. Or choose **Disconnect** in the account menu and
connect again.

**What does "Verified" mean on the explorer?**
The contract's source code is published and compiled to exactly the code on the chain. It says nothing
about whether a project is good.

**Where are my NFT pictures stored?**
Uploaded pictures are stored on the chain inside each NFT's data. Linked pictures stay where the link
points (IPFS or a web host). See [NFT pictures, JSON and folders](nft-json).

**Can I change an NFT after minting?**
No for NFTs minted with their own data. For folder collections the owner can fix the folder link until
calling `freezeMetadata`, which is final.

**When do mining, Stake & earn and validator staking open on mainnet?**
Mining starts at the Network Launch block, planned for 1 July 2027. Stake & earn opens with the release contract,
which is installed before the listing and after its independent audit. Validator staking opens after an
independent audit; its rewards start in month 19 after the listing. Each page shows the date or the state.

**Are private transactions on mainnet?**
Only as an optional trial, with limits and an end date, and not in every country: see
[Private transactions](private). It is not independently audited, and nothing on the chain needs it.

## Words

| Word | Meaning |
|---|---|
| Wallet | The app that holds your keys and signs for you |
| Gas, fee | What the network charges to process a transaction, paid in {{SYMBOL}} |
| Safe, multisig | A wallet that needs several owners to approve |
| Timelock | A contract that runs a change only after a public waiting time (48 hours) |
| Lock, vesting | Coins released on a schedule |
| Mint | Create new tokens or NFTs |
| Renounce ownership | Leave a contract with no owner, for good |
| IPFS | A network for files addressed by their content; links start with `ipfs://` |
