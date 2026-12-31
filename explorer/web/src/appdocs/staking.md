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

- **Of every reward, 25% goes to GHAI**, the Global Health Access Initiative, and 75% to the validator:
  of 15%, 17% and 20% the validator receives 11.25%, 12.75% and 15%. Example: 1,000,000 {{SYMBOL}} bonded for 3 years
  earn 200,000 in a year at the target rate, 150,000 for the validator and 50,000 for GHAI. GHAI takes nothing
  from the bond.
- Misconduct, such as sealing two different blocks, can cost part of the bond, only through the public 48-hour timelock.
- Minimum bond: 1,000,000 {{SYMBOL}}. Rewards are paid on the first 1,000,000 of it.
- A limited number of validator slots.
- After the lock ends, unbonding takes 21 days before the bond can be withdrawn.
- There is no delegation: each validator bonds its own {{SYMBOL}}.

## Become a validator

Staking is only one part. A validator seals blocks, so each one is checked and voted in first. The whole path is on
[oys.bio/validator-application](https://oys.bio/validator-application), and the rules and the complete guide are on
[GitHub](https://github.com/OYSBIOCHAIN/OYS-BIO-VALIDATORS):

1. **Apply** with the public form on GitHub.
2. **Send your node's public keys** as a pull request. An automatic check reads the file.
3. **Send your papers in private** to OysBio: identity, the fixed IP address and the address of the node.
4. **Run on the testnet** for 30 days in a row.
5. **Two people of OysBio agree**, you place the bond, and the validators vote.

OysBio never asks for a private key, a password or a recovery phrase. A full node or an RPC node needs no application:
anyone can [run one](https://docs.oys.bio/run-a-node).

## Place the bond

1. Note the signing key of your node (the address it seals blocks with).
2. On [Validator staking](/staking), under **Your validator**, enter the **Validator name**, the
   **Signing key** and the amount, choose a lock term and press **Register and bond**.
3. The page shows **Pending** until the Validator staking Safe (3 of 4 signatures) approves the registration and the
   validators have voted.
4. Then your validator is active and earns. Press **Claim rewards** at any
   time; **Add stake** and **Relock** are there too.

A candidate that is not accepted gets its whole bond back with **Withdraw stake**.

## On mainnet

The validator staking contract is deployed on mainnet but closed. It is audited internally and opens only after an
external audit, which will be commissioned once funding is available. Its rewards start in month 19 after the listing, when both sales are fully released: planned for
December 2028. Until then, try the same steps with test coins on the testnet.
