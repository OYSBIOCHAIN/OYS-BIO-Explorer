# Security policy

## Reporting a vulnerability

Please report security issues in the OysBio explorer privately, in one of these ways:

- Email: [security@oys.bio](mailto:security@oys.bio)
- GitHub's private vulnerability reporting for this repository (**Security** tab,
  [**Report a vulnerability**](https://github.com/OYSBIOCHAIN/OYS-BIO-Explorer/security/advisories/new))

Do not open a public issue, pull request or discussion about it. For other questions, write to
[admin@oys.bio](mailto:admin@oys.bio).

Please include:

- the explorer version, the page or API endpoint, and where you saw it (explorer.oys.bio, explorer-testnet.oys.bio or
  your own installation);
- the network (Mainnet 69797 or Testnet 69798) and, where it applies, block numbers, addresses or transaction hashes;
- steps to reproduce, and what an attacker gains;
- whether the issue is already public or known to others.

Never send a private key or a recovery phrase. You do not have to give your name.

The full rules are on [oys.bio/security](https://oys.bio/security#report). In short:

- **Testing.** Use the Testnet wherever you can, and your own accounts. If you reach funds or data of others, stop, take
  no more than the proof needs, and tell us. Do not slow down or stop a service that others use. Keep the finding to
  yourself until it is fixed or we have agreed on a date.
- **Our answer.** A person answers within 3 working days, by email or in the report on GitHub, and you have our view of
  how serious the finding is within 10. After that, news at least every 14 days until it is closed.
- **Publication.** We agree on a date with you: normally when the fix is live, and no later than 90 days after your
  report unless we agree otherwise. With your agreement we name you beside the finding in the public register.
- **Good faith.** Research that follows these rules is welcome. We will not take legal action against you for it and will
  not ask others to. If you are not sure whether something is allowed, ask first. We cannot speak for other companies or
  authorities.

Reports received from 1 January 2027 can earn a reward in $OYS. The amounts, the yearly limit and the conditions are on
[oys.bio/security](https://oys.bio/security#report).

## Supported versions

| Version | Supported |
| --- | --- |
| The latest [release](https://github.com/OYSBIOCHAIN/OYS-BIO-Explorer/releases) and `main` | yes |
| Earlier releases | no: update to the latest |

Issues in the node, the contracts or the networks themselves belong to
[OYS-BIO-CHAIN](https://github.com/OYSBIOCHAIN/OYS-BIO-CHAIN/blob/main/SECURITY.md).

## Security reviews

Every change goes through an internal security review; a summary of the current revision is published at
[oys.bio/security](https://oys.bio/security). The explorer has been audited internally; an external audit will be
commissioned once funding is available.
