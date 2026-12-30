# Questions

Short answers about the wallet, the apps and the two networks.

**Do I need {{SYMBOL}} to use the apps?**
Yes, for network fees, which are a fraction of a cent. Mining is the exception: the relayer sends
solutions for you.

**Why do the apps need a connected wallet?**
Every app works with your address and your signature. The docs, the team page and the home page are
open to everyone.

**Which wallets work?**
Any EVM browser wallet: OysBio Wallet (Chrome Web Store, through `wallet.oys.bio`), MetaMask, Rabby and others. On a phone, use your wallet app's
built-in browser.

**What is a hybrid account?**
An account that signs with two keys: the usual one (ECDSA) and a post-quantum one (ML-DSA-44). Both must be right for every
transaction. It is optional and works on both networks, each on its own. In OysBio Wallet it is under **Settings, Hybrid account**; both
keys come from your recovery phrase, and the address stays the same. Turning it on takes one transaction, and later transfers
cost about three times the usual fee. After that only OysBio Wallet can send from the address, and it cannot be turned off
again. Some things that ask only for a signature do not
work with it: a free name through the relay, for example, or a signed Safe approval (this app then sends a small transaction
instead). Read the points the wallet shows before you agree.

**What is the quantum vault in OysBio Wallet?**
A second place for {{SYMBOL}} on {{NAME}}, made from the same recovery phrase. It signs with hash-based one-time
signatures, designed to resist future quantum computers; every transfer uses a new key. An account is controlled by an
elliptic-curve key, so the vault is a small contract of its own, with its own address, that only its one-time keys can
move. From wallet 0.10.8 the wallet shows one Total {{SYMBOL}} (tap it to see the account and the vault apart), and Send
takes from the account first, then from the vault, and shows the split before you sign. On the mainnet the vault is a
trial with real OYS, and its contract is audited internally; an external audit will be commissioned once funding
is available. Keep small amounts in it.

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
which is audited internally and installed before the listing; external audit commissioned once funding is available.
Validator staking opens after its external audit, commissioned once funding is available; its rewards start in month 19 after the listing. Each page shows the date or the state.

**Are private transactions on mainnet?**
Only as an optional trial, with limits, and not in every country: see
[Private transactions](private). Deposits have no fixed end date; any end is announced on oys.bio/announcements,
and withdrawing always goes on. It is audited internally; an external audit will be commissioned once funding is
available. Nothing on the chain needs it.

**Can I bring coins from another chain?**
Not into OysBio Chain yet. The [Bridge](dex#bridge) on mainnet moves coins between other chains; on the testnet it moves test
ETH from and to Sepolia.

**Can I run a node or a validator?**
A node: yes, anyone can, without asking ([guide](https://docs.oys.bio/run-a-node)). A validator applies first, runs on the
testnet for 30 days and is then voted in: [how to apply](https://oys.bio/validator-application).

**What is the OysBio Foundation?**
It looks after GHAI, the health programme of OysBio: 25% of every reward goes to it. OysBio runs the Foundation; it is not a
registered legal body. More is on [foundation.oys.bio](https://foundation.oys.bio/), the figures are on
[oys.bio/ghai](https://oys.bio/ghai).

**Can my wallet have an email address?**
Yes, on mainnet, with one of its names. Open `email.oys.bio`, connect the wallet and pick the name: the
address is name@oys.bio. The mailbox opens with a signature of your wallet and a code from an authenticator
app. Letters between OysBio mailboxes are locked for your wallet in your browser and
stored on OysBio Chain. Mail with other email providers is normal email. A mailbox is free with 10 MB for
attachments; 500 MB costs 1,000 OYS a year. Sign the mail key text only on `email.oys.bio`: a site that
has that signature can read your mail.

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
