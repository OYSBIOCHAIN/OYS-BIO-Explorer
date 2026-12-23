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

Test only on your own installation or on the Testnet explorer. Do not attack explorer.oys.bio, the public RPC
endpoints or other people's funds, do not flood the public sites with requests, and do not access data that is not
yours.

You will receive an answer by email, or in the report itself on GitHub. We publish the advisory once the fix is live.

There is no bug bounty programme at this time.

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
