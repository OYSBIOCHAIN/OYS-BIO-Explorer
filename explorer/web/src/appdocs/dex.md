# OysBio DeFi

OysBio DeFi, at `dex.oys.bio`, lets you exchange tokens straight from your wallet. There is no order book and no account to open:
every trade is made against a **pool** that holds two tokens, at the price the pool sets.

## How the price is set

A pool keeps the product of its two balances constant (x · y = k). Buying one token adds the other to the pool and
takes some of the first out, so each buy makes the next one a little dearer and each sell a little cheaper.

- **Pool fee:** 0.30% of every swap. 0.25% stays in the pool for its liquidity providers and 0.05% goes to the
  OysBio FeeVault (the protocol fee, paid as pool tokens).
- **Price impact:** how far your own order moves the price. The ticket shows it before you sign; above 15% the page
  refuses the order.
- **Slippage tolerance:** how much the price may move between signing and the block that includes your swap. If it
  moves more, the swap is cancelled by the contract and nothing changes hands. The default is 0.5%.

## Swap

1. Open [Swap](/swap) and choose the token you pay and the token you get.
2. Type an amount in either field; the other one follows the pools.
3. Check the rate, the price impact, the minimum you receive and the route. A swap goes through up to three pools.
4. The first time you sell a token, the button says **Approve, then swap**: your wallet asks twice, once to let
   the router use that token, once for the swap. {{SYMBOL}} itself needs no approval.

> When two tokens have no pool of their own, the swap goes through another token (for example from the first token to {{SYMBOL}}, and from {{SYMBOL}} to the second),
> paying the pool fee in each pool on the way.

> Anyone can create a token and a pool. Tokens that OysBio has not checked are marked **Not listed** and the
> ticket warns you about them: a token can copy any name and picture, so check its address on the explorer first.

## Trade

[Trade](/trade) shows one market at a time: its price, the change over 24 hours, a price chart from the trades on
the chain, and the latest trades. **Buy** pays with the second token of the pair and **Sell** sells the first.
Orders fill at once against the pool; there are no limit orders.

## Liquidity

1. Open [Liquidity](/liquidity), choose the two tokens and enter one amount: the other follows the pool's ratio.
2. Press **Add liquidity**. You receive pool tokens ({{LP}}) that stand for your share of the pool.
3. Your share earns 0.25% of every swap through that pool, in proportion to it.
4. **Remove** takes out 25%, 50%, 75% or all of your share, at any time.

If no pool exists yet for the two tokens, your deposit creates it and **sets its starting price**. Choose amounts
that match the price elsewhere, or others can buy from you at your price.

The page compares the price of the pool, or of your two amounts, with the known price of {{SYMBOL}} where it has one. When they
are more than 5% apart, or when almost nothing stands behind the pool's price, it asks you to check the price and tick a box first.

> When everybody has taken their tokens out, a few smallest units stay in the pool, and the price they show can be far
> off. The page then says that the pool is almost empty and sends no deposit that would follow a wrong price.

A token that is not on the OysBio list is marked in the tables and beside your deposit. Check its address before you add it to a pool.

> The tokens in a pool move with the price: when one rises against the other, the pool holds less of it than you
> put in. Your share of the pool and of its fees stays the same.

## NFT market

The NFT market has its own site, `nft.oys.bio`. It sells NFTs for {{SYMBOL}} at a fixed price.

- **To sell:** open your NFT there, set a price and press the button. Your wallet asks twice: first for the price, then to
  let the market move that one NFT. It is for sale once both are done. The NFT stays in your wallet until it sells.
- **To buy:** press **Buy now** on an NFT and pay its price. The NFT arrives in the same transaction. If the seller has
  changed the price or the listing since you opened it, nothing is bought and you keep your coins.
- **Where the price goes:** the market fee (2%) to the OysBio FeeVault, the royalty the collection asks for
  (honoured up to 10%), and the rest to the seller. If the fee or the royalty goes up after you listed, your listing
  still pays what applied when you made it.
- **Cancel** ends a listing at any time. Sending the NFT elsewhere ends it too.
- **Prices from an earlier market contract** are not shown for sale. Your account page and the page of the NFT show them, so
  you can cancel them, list again, or withdraw a payment that waits there.
- **Names** are NFTs too. Before you buy one, the page shows its kind and expiry: a free name renews free only for the
  wallet that registered it. See [Wallet names](names).
- Each NFT shows whether its collection was made with OysBio Studio, has a verified contract, or is unverified.
  Anyone can make a collection with any name: check unverified ones before you buy.

## Bridge

On the testnet, [Bridge](/bridge) moves value between Sepolia and the OysBio testnet. Sepolia test ETH is locked in the
bridge contract on Sepolia and the same amount arrives here as sepETH; sending sepETH back burns it and releases the
ETH on Sepolia. A transfer usually arrives within two minutes, and the page follows it until it does, also after you
reload the page. Each transfer needs the signatures of several bridge validators; OysBio runs them and the relayer. For
the Sepolia side your wallet must have Sepolia as a network. MetaMask has it; in OysBio Wallet you add it as a network of
your own first. Test ETH and sepETH have no value.

**Smart routing.** On the OysBio side you can pick any OysBio DeFi token instead of sepETH. The page prices every pool
path (up to three pools), uses the one that pays the most, and shows each step, the minimum you receive and the price
impact before you sign. You can compare the other paths and pick one yourself.

- **Coming in** (Sepolia ETH to, say, tUSDC): the ETH is bridged as sepETH first. Once it has arrived, the page offers
  the swap at the pool price of that moment. That is a second transaction on OysBio Chain, so your wallet needs a little
  tOYS for gas (free from the [faucet](/faucet)). You can also keep the sepETH and swap it later.
- **Going out** (any token to Sepolia ETH): the swap into sepETH and the bridge transfer happen in one transaction,
  through the swap bridge contract. It has no owner and keeps nothing between transfers. If the price moves beyond your
  slippage tolerance before the transaction is mined, nothing happens and nothing is spent but gas.

The page also shows whether each direction is open: a direction pauses when the relayer runs out of gas on the
destination chain (transfers then wait, nothing is lost) or when the backing does not add up.

**What the page checks.** The bridge contracts, the chains and the fee of each route are written into the page itself.
If the server names another contract, another chain or another fee, the page refuses and sends nothing. The bridge
from and to the testnet delivers to the same address on the other chain, so an account with contract code (a smart contract wallet, such as a
Safe) cannot send here: it may not exist at that address on the other chain. Connect a regular account.

**Between other chains.** On the mainnet the Bridge page moves coins between other chains (Ethereum, Base, BNB Chain,
Solana, TRON and others) through independent routers.

1. Choose what you send and what arrives, and type the amount.
2. Under **Routes** the page compares what arrives, the cost and the time, and marks the best price and the fastest. The
   cost holds the OysBio fee and the fee of the router; the network fee of the chain you send from comes on top.
3. Pick a route and sign in your wallet, on the chain you send from. **Your transfers** follows it until it arrives. The
   list is kept in your browser only.

The page checks every answer against the routers' contracts and fee limits written into it. A **private** route does not match
the payment in and the payout on the chains. On a private route the least you receive is never more
than 3% below the amount shown. With a smart contract wallet, type an address you control on the other chain.

Into and out of OysBio Chain on the mainnet is not open yet. It opens only when its conditions are met: bridge validators run
by independent operators, each reading its own nodes, ownership by the OysBio Treasury timelock, a pause and a rate
limit, and an external audit. The contracts are audited internally; an external audit will be commissioned once funding
is available.

## The contracts

The pools, the factory and the router are Uniswap V2 code (GPL-3.0) with three changes: the pool token is called
{{LP}}, the wrapped coin is WOYS, and the pool address formula follows from those. The NFT market is OysBio's own
contract. All of them are verified on the explorer. Their settings (fees and fee address) can only be changed by
the OysBio Treasury timelock, after a public delay of 48 hours on the mainnet. In an emergency the guardian Safe can stop
new listings and sales on the market at once; cancelling and withdrawing keep working, and only the timelock starts it
again.
