# Security policy

## Supported versions

Security fixes are made for the latest release of Rupture Atlas only. Update to the latest image before reporting.

| Version | Supported |
|---|---|
| 1.x (latest) | Yes |
| Earlier | No |

## Reporting a vulnerability

**Do not open a public issue.** Use GitHub's private reporting instead: the *Security* tab of the repository, then *Report a vulnerability*. Only the maintainer can read the report.

Please include:

- what an attacker could do, and from where (local network, Internet, another container, a signed-in player);
- the steps to reproduce it, and the Rupture Atlas version and game build;
- any log lines or requests that show it, with passwords, addresses and player IDs removed.

Rupture Atlas is maintained by a volunteer. You will get an acknowledgement within a week, and an estimate for a fix once the problem is confirmed. Please give us reasonable time to publish a fix before disclosing it. Reporters are credited in the release notes unless they prefer otherwise.

## Scope

In scope: the code of this repository and the image built from it, including the web interface, the sign-in, the supervisor and the way the game server is started and confined.

Out of scope: vulnerabilities of the StarRupture game or its dedicated server themselves, which belong to [Creepy Jar](https://www.creepyjar.com/), and of Wine, SteamCMD, Debian or Docker. If a game flaw can be reached through Rupture Atlas, for example because the game management service is exposed despite the protections described in [docs/security.md](docs/security.md), that is in scope.
