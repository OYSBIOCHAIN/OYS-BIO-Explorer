# Validator staking

[Validator staking](/staking) is for operators who run a validator node. You bond {{SYMBOL}}, run the
node, and earn a target yearly reward on the first 1,000,000 {{SYMBOL}} of the bond, paid from the reward
pool and not guaranteed.

## Terms

| Lock | Target reward a year |
|---|---|
| 6 months | 15% |
| 1 year | 17% |
| 3 years | 20% |

- Minimum bond: 1,000,000 {{SYMBOL}}. Rewards are paid on the first 1,000,000 of it.
- A limited number of validator slots.
- After the lock ends, unbonding takes 21 days before the bond can be withdrawn.
- There is no delegation: each validator bonds its own {{SYMBOL}}.

## How to register

1. Set up your node and note its signing key (the address it seals blocks with).
2. On [Validator staking](/staking), under **Your validator**, enter the **Validator name**, the
   **Signing key** and the amount, choose a lock term and press **Register and bond**.
3. Your registration waits for approval by the Validator staking Safe (3 of 4 signatures). The page
   shows **Pending**.
4. Once approved your validator is active and joins the validator set. Press **Claim rewards** at any
   time; **Add stake** and **Relock** are there too.

A candidate that is not accepted gets its whole bond back with **Withdraw stake**.

## On mainnet

The validator staking contract is deployed on mainnet but closed. It is audited internally and opens only after an
external audit, which will be commissioned once funding is available. Its rewards start in month 19 after the listing, when both sales are fully released: planned for
December 2028. Running a validator needs a node set up as described in the validator guide; contact the OysBio team before you bond.
