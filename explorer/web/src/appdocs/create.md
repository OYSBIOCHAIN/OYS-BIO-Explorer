# Create: tokens, meme coins, NFTs and locks

The [Create](/create) page (OysBio Studio) makes a contract for you without code. You fill in a form,
the preview shows what you will get, and your wallet signs. Each contract is one of three fixed
templates built on OpenZeppelin and tested for the OysBio network. The explorer recognises them and
shows their source as **Verified** within seconds.

> **You are the issuer** of what you make. OysBio does not review, list or endorse tokens, meme coins
> or NFTs made here.

## Token

1. Choose **Token**.
2. Enter a name (up to 40 characters) and a symbol (1 to 11 letters or digits). The name and symbol
   of the {{SYMBOL}} coin are reserved.
3. Add a **coin picture** (optional, recommended) and a short description. The picture is made small
   and stored in the token itself (`contractURI`), so the explorer, the Studio and wallets that read
   it show your logo without any web host.
4. Enter the starting supply. All of it goes to your address.
5. Choose **Fixed forever**, or **I can mint more, up to a cap** and enter the maximum supply.
6. Press **Create token** and confirm in your wallet.

After it is live you can add it to your wallet with one button, open it on the explorer and send it
with [Multi-Send](multisend). With a cap you, as owner, can mint more from the explorer (`mint`);
you can give that right up for good with `renounceOwnership`. The owner can change the picture
(`setContractURI`) until ownership is given up. Holders can burn their own tokens.
Decimals are 18 unless you change them under **Advanced**.

## Meme coin

A meme coin here is a token with a large fixed supply (1,000,000,000,000 unless you change it), all
sent to you, with its own coin picture. With **Give up ownership right after launch** (on by default) the page sends a second
transaction that leaves the contract with no owner at all, so nobody can ever mint more or change
anything. That is final, and it is what buyers usually look for.

## NFT collection

1. Choose **NFT collection**, then a name and a symbol.
2. Optional: a collection picture and a description. They are stored on the chain and shown by
   marketplaces that read `contractURI`.
3. Size: **No limit**, or **A fixed number** (for example 115). The limit can never be raised.
4. Where each NFT's data lives:
   - **On the chain, added here**: you add NFTs on the next step with pictures or a JSON set.
   - **In my IPFS or web folder**: enter the folder link ending in `/`. NFT number N reads `N.json`
     from that folder.
5. Royalty on resales, 0 to 10%, paid to you. It is a request to marketplaces; a contract cannot force
   it.
6. Press **Create collection**.

Only you, the owner, can add NFTs to your collection. Read [NFT pictures, JSON and folders](nft-json)
for the three ways to add them.

## Token lock

A lock holds {{SYMBOL}} or any token for a receiver (you or someone else) and releases it on schedule.

- **All on one date**: nothing before the date, everything after.
- **Bit by bit over time**: from a start date to an end date, a little every second, with an optional
  first-unlock date (cliff) before which nothing is released.

For {{SYMBOL}} the amount goes in with the creation transaction. For a token the page sends a second
transaction that moves the tokens into the lock. Anyone may press **Release unlocked**; the unlocked
part always goes to the receiver. Nobody, not even the creator, can take a lock back early. The
receiver may hand the lock to another address with `transferOwnership` on the explorer.

Never call `renounceOwnership` on a lock: it does not lock anything more, it leaves the lock without a receiver, and what
unlocks after that is lost. Locks made now refuse it. Locks made earlier still accept it, so on those, hand the lock to
another address with `transferOwnership` instead.

## Your contracts

The list at the bottom of the page shows everything this wallet made with the Studio on the current
network, with shortcuts to add NFTs, release a lock or open the explorer.
