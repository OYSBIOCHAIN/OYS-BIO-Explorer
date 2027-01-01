# Testnet tools

These tools are on the testnet only, at `app.oys.bio/testnet/`. Test coins (t{{BASE_SYMBOL}}) have no
value and the testnet may be reset.

## Faucet

The [faucet](/faucet) sends 1 t{{BASE_SYMBOL}} plus a small set of test tokens to your address, enough for
hundreds of test transactions.

- **Once every 7 days** for each address, and at most 4 requests from one internet connection in that time.
- **A little work first.** Your browser solves a small calculation before each request, usually in a few seconds. It keeps
  programs from emptying the faucet; every further request of your connection takes more work.
- **Not above 20 t{{BASE_SYMBOL}}.** An address that already holds more gets nothing.

| Test token | One request sends | Decimals |
| --- | --- | --- |
| tUSD | 10 | 6 |
| tUSDC | 1 | 6 |
| tUSDT | 1 | 6 |
| tETH | 0.0005 | 18 |
| tBNB | 0.002 | 18 |
| tSOL | 0.01 | 9 |
| tBTC | 0.00002 | 8 |

> **These are not the real coins.** tUSDC, tUSDT, tETH, tBNB, tSOL and tBTC are test stand-ins with the
> same decimals as the coins they are named after, so you can try every app with familiar assets. They
> are not backed by anything, have no value and exist on the testnet only; the contract refuses to be
> deployed on mainnet. Each picture carries a TEST label.

Their addresses are on the faucet page; each contract is verified on the testnet explorer.

## Privacy pool

The [privacy pool](/privacy) (Privacy Pools) lets you send t{{BASE_SYMBOL}} without a public link between sender and
receiver, while keeping a way to prove where the money came from.

1. **Unlock**: your wallet signs a message that creates your private keys. It costs nothing. Keep the
   recovery key the page shows; it opens your private balance on any device.
2. **Deposit** at least 0.01 t{{BASE_SYMBOL}}. A fee of 5% is taken from every deposit for the OysBio vault;
   the page shows the fee and your private balance before your wallet opens. The deposit is checked and
   approved after a short waiting time (about 10 minutes on the testnet).
3. **Withdraw** to any address privately through the relayer: it pays the network fee for you and takes no
   further fee. The relayer takes withdrawals of at least 1 t{{BASE_SYMBOL}}. You can also withdraw directly
   from your own wallet, which links that wallet to the withdrawal; the 5% was already taken on deposit
   either way.
4. **Report**: you can make a report that shows an auditor which deposits a withdrawal came from,
   without making it public.

A deposit that is flagged can only go back to the address that made it.

## Private swap and bridge

The [Private swap and bridge](/private/pool) page puts your balance in the pool at the centre and spends
it three ways. It uses the same keys as the privacy pool page, so both show the same balance.

1. **Add**: t{{BASE_SYMBOL}} goes straight into the pool. tUSDC, tUSDT, tETH or sepETH from your wallet,
   or ETH from Sepolia, goes to a one-time deposit address that swaps it to t{{BASE_SYMBOL}} and adds it
   to your private balance. Adding is public, like any deposit, and the amount can be spent privately
   after the approval wait (about 10 minutes).
2. **Send** t{{BASE_SYMBOL}} to any address.
3. **Swap**: the receiver gets tUSDC, tUSDT, tETH or sepETH instead.
4. **Bridge**: the receiver gets ETH on Sepolia.

Every payment is a private withdrawal: your device makes the proof and the relayer sends it, so no
wallet of yours signs it or pays its gas. Swaps and bridge transfers go through OysBio Intents: the page
asks for a quote, checks that the one-time deposit address really belongs to that quote, and only then
sends the withdrawal to it. That address can only swap at or above the quoted minimum and deliver as the
quote says; if it cannot settle within 30 minutes, the t{{BASE_SYMBOL}} goes to the receiver's address on
this chain instead, never back to your wallet. The deposit address swaps through the OysBio DeFi pools
itself, at the pools' price: OysBio Intents runs in router mode only, with no solver inventory and no spread. Costs: the 5% deposit fee of the
privacy pool and the pool fee of 0.3% per pool on the way.

> **One payment spends one deposit.** The most you can send in one go is your largest approved deposit;
> what is left of it stays in your private balance.

> **Not on mainnet yet.** The privacy pool is audited internally. It comes to mainnet only after an external audit,
> which will be commissioned once funding is available, and written approval.

## Private transfers

To pay t{{BASE_SYMBOL}} from a private balance with a zero-knowledge proof, see [Private transactions](private). The privacy
pool above is a separate feature with its own balance.

## Bridge to Sepolia

The [Bridge](/bridge) of the testnet moves test ETH between Sepolia and this network. The steps are on
[OysBio DeFi](dex#bridge).

## Airdrop

The airdrop has 3,000,000 {{BASE_SYMBOL}}. 2,000,000 of them are shared out among the people who test OysBio here from 1 February to
31 May 2027 (UTC). The other 1,000,000 are for tasks on Mainnet later; their rules are published before they start. You
join on the [airdrop site](https://airdrop.oys.bio) with an address and a human check; nothing is signed, and no e-mail or name is asked.

- A week counts when your wallet sent transactions on two days and used one product. It gives 10 points, 5 more for each different
  product (at most six), and 10% more for every counted week in a row before it, up to double.
- Single tasks give points once. Mining counts by the day, at most five days a week.
- Once in 30 days the page asks for a new human check. Days of a month without it do not count. Joining and this check do not work through a VPN.
- 25% of each part goes to GHAI. No amount is promised: it depends on how many people take
  part. Your t{{BASE_SYMBOL}} are never exchanged for {{BASE_SYMBOL}}; only the points count.
- Addresses whose first coins came from the same private address count as one person. All rules are in the
  [tokenomics](https://oys.bio/tokenomics#the-airdrop).

## GHAI

GHAI, the Global Health Access Initiative, is the health programme of the OysBio Foundation. Of every reward that mining,
validator staking, Stake & earn, the airdrop and the release trial pay here, 25% goes to a public contract for GHAI and 75%
to you. The part of GHAI never comes out of coins you stake, bond or hold. Here it is test coins; the GHAI contract with real $OYS stands on
mainnet. The figures and the rules are on [oys.bio/ghai](https://oys.bio/ghai).
