# Security policy

The code here runs real communities, where real players play. A security problem in it can let someone cheat, get around
a ban, take over an account or an admin page, or take a server down, so please report it privately and give us the
chance to fix it first.

## Please don't

- open a public issue or pull request about it,
- post it in a Discord channel, on social media or in a video,
- test it against other people's accounts or communities, or keep using it after you've confirmed it works,
- run denial-of-service tests against anyone's servers.

## How to report

Open the **Security** tab of this repository and choose **Report a vulnerability** (only the maintainers can see it),
or message a maintainer directly and say you have a security report.

Include what it affects (backend, server machine, launcher, QLClient.dll), how to reproduce it, and what someone could do
with it. We answer within a few days.

## How this repository protects its code

- **Merging needs a verified contributor.** Anyone can open a pull request, but it can only be merged when its author
  is on the approved list (by GitHub account ID, not username), every commit carries a signature GitHub verified,
  and every commit was written by an approved account. The **Contributor verified** check tests this on every pull
  request. Details: [CONTRIBUTING.md](CONTRIBUTING.md#contributor-verification).
- **The owner approves sensitive changes:** backend, launcher, native code, agent, installers, dependencies, tests and
  workflows ([CODEOWNERS](.github/CODEOWNERS)). A new push cancels earlier approvals.
- **Checks before merging:** tests and builds, CodeQL code scanning and dependency review must pass.
- **Pull requests can't reach secrets or write access.** Workflows run with a read-only token, actions are pinned to
  exact commits, and the repository holds no Actions secrets. The contributor check never runs a pull request's
  code. Releases are built and published by the owner, never by a workflow.
- **Nothing is merged automatically.**

The settings behind this are listed in [.github/REPOSITORY-SETTINGS.md](.github/REPOSITORY-SETTINGS.md). None of it
affects downloading, building or hosting the project.

## For hosts

- Your admin page is as safe as your admin passwords: use long ones, one per admin.
- The first admin account is made on the backend's own PC, or from another PC with the setup code the installer shows.
  Make it right after installing.
- Before opening your server to the internet, follow [Before you go public](SELF-HOSTING.md#6-before-you-go-public).
- Keep `backend/data` and `agent/data` private: they hold players' sessions and your server machines' credentials.
- Players on the internet: put https in front of the backend. [SECURITY-DEPLOYMENT.md](SECURITY-DEPLOYMENT.md) shows how.
