# Mining

[Mining](/mining) pays {{SYMBOL}} for work done by your device. Your browser (or the miner app) searches
for numbers whose hash falls under a target; each solution found is paid from the mining pool straight
to your address. Mining does not make blocks and does not secure the chain; it shares out the Mining
rewards allocation by work.

## How to mine in the browser

1. Open [Mining](/mining). Your connected address is filled in; you can mine to another address.
2. Choose how many threads to use with the slider.
3. Press **Start**. The console shows your hash rate, solutions found and what you earn.
4. Press **Stop** whenever you like.

You do not need {{SYMBOL}} for fees: the relayer sends your solutions for you and keeps 2% of each
reward.

## Rules

- Each solution pays a base reward of 0.1 {{SYMBOL}}. A 5-minute round pays at most 125 solutions on Mainnet,
  so at most 3,600 OYS a day goes to all miners together, boosters included (the Testnet allows up to 250
  a round). The difficulty adjusts every 5 minutes.
- **Free mining** pays at most 2 {{SYMBOL}} a day per address. The page miner stops when you reach it.
- **On the testnet** 25% of every reward goes to GHAI, the Global Health Access Initiative, and 75% to you. Example: of
  a solution of 0.1 you get 0.075 and GHAI 0.025, and of the free 2 a day you get 1.5 and GHAI 0.5. The fee of the
  relayer is taken from your part.
- A **booster** lifts the daily limit and multiplies each reward (1.1x to 2.5x). The page lists the boosters
  and their prices; buying one takes your wallet's confirmation.
- Mining runs until the pool is used up.

## Miner app

For long sessions, the command-line miner uses all your cores without a browser. Download it from
`https://oys.bio/miner/`.

## On mainnet

The mainnet mining contract is deployed and opens at Network Launch. Until then the page shows a
countdown to the start. Try it on the testnet now.
