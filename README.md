# Quantum League Revival (self-host edition)

![JavaScript](https://img.shields.io/badge/JavaScript-Node.js-339933?logo=nodedotjs&logoColor=white) ![C#](https://img.shields.io/badge/C%23-.NET_8-512BD4?logo=dotnet&logoColor=white) ![C++](https://img.shields.io/badge/C%2B%2B-game_mod-00599C?logo=cplusplus&logoColor=white) ![PowerShell](https://img.shields.io/badge/PowerShell-setup-5391FE?logo=powershell&logoColor=white) ![Shell](https://img.shields.io/badge/Shell-Linux_setup-4EAA25?logo=gnubash&logoColor=white)
![UI](https://img.shields.io/badge/UI-Avalonia-8B44AC?logo=avaloniaui&logoColor=white) ![Platforms](https://img.shields.io/badge/Platforms-Windows_%7C_Linux-0078D6?logo=windows&logoColor=white) ![License](https://img.shields.io/badge/License-GPL--3.0-blue?logo=gnu&logoColor=white) ![Release](https://img.shields.io/badge/Release-1.0.3_beta-orange?logo=github&logoColor=white) ![Game build](https://img.shields.io/badge/Game_build-6540531-555555?logo=steam&logoColor=white)

Quantum League Revival brings Quantum League back: casual and ranked, solos and duos, custom matches, parties and
ratings, on servers anyone can run. This repository holds everything a community needs: the backend, the server
machines that run matches (Windows or Linux), the game mod (`QLClient.dll`) and the players' launcher.

> **Status: early.** Everything listed below works and has been played, but it is new: expect rough edges, and please
> report them under Issues.

## Watch it

[![Quantum League Is Back: Play With Friends Again (custom matches, 2v2, ranked and the full setup)](https://img.youtube.com/vi/RjgmKQgmhB8/maxresdefault.jpg)](https://www.youtube.com/watch?v=RjgmKQgmhB8)

From a fresh install to custom matches, 2v2 and Ranked: [watch on YouTube](https://www.youtube.com/watch?v=RjgmKQgmhB8).

## Just want to play?

Download the launcher from [Releases](https://github.com/techwhipped/quantumleague-selfhost/releases/latest): `QuantumLeague-Revival-<version>.zip` (Windows) or `QuantumLeague-Revival-<version>-linux.tar.gz` (Linux). Unpack it, start **QuantumLeague-Revival**, type the address of a community (yours or someone else's) and press **PLAY**. Nothing else to set up: it finds your Steam copy of Quantum League by itself, or asks once where the game is.

## What's here

| Path | What it is | Read |
|---|---|---|
| [`backend/`](backend/) | Accounts (no passwords: sign-in codes), matchmaking, ratings, custom matches, parties, friends, results, and the admin page. Node.js, no packages. | [Self-hosting, step 1](SELF-HOSTING.md#1-your-backend) |
| [`agent/`](agent/) | The server machine: starts a dedicated match server for every match the backend makes, watches it and closes it. Windows natively, Linux under Wine. | [Self-hosting, step 2](SELF-HOSTING.md#2-your-server-machines) |
| [`client/`](client/) | `QLClient.dll` (the changes to the running game, for players and match servers) and `QLStart.exe` (starts the game with it). | [`BUILDING.md`](BUILDING.md) |
| [`launcher/`](launcher/) | **Quantum League Revival**: the players' launcher (Windows and Linux; .NET 8, Avalonia). Sign in, play, matchmaking, friends and invites (shown in the game), leaderboard, history and party. | [launcher/README.md](launcher/README.md) |
| [`setup/`](setup/), `Install.bat`, `Install-Server.bat` | **Installers**: Windows (`Install.bat` for everything on one PC, `Install-Server.bat` for a PC that only runs matches) and Linux (`setup/install-linux.sh`). `make-kit.py` packs the server kit. | [Quick install](SELF-HOSTING.md#quick-install) |
| [`test/`](test/) | `e2e.mjs`: real matches with hidden copies of the game, every mode. | [Tests](#tests) |
| [Releases](../../releases) | `QuantumLeague-SelfHost-Server-*.zip`: the ready-built server kit (both systems). `QuantumLeague-Revival-*`: the launcher for players (Windows and Linux). | |
| [`SELF-HOSTING.md`](SELF-HOSTING.md) | The whole path, end to end. | start here |
| [`SECURITY-DEPLOYMENT.md`](SECURITY-DEPLOYMENT.md) | https, who may use plain HTTP, server machine credentials, a private admin page, and moving from the shared key. | before going public |
| [`NOT-INCLUDED.md`](NOT-INCLUDED.md) | What isn't in this repository and why. | |
| [`CREDITS.md`](CREDITS.md) | Who made this possible. | |

## How it fits together

```
  players' PCs                                   your machines
 ┌───────────────────────────────┐             ┌────────────────────────────────────────┐
 │ Quantum League Revival        │── HTTP ───▶ │  Backend (backend/): accounts,          │
 │ launcher                      │             │  matchmaking, ratings, rooms, parties,  │
 │ Quantum League + QLClient.dll │── HTTP ───▶ │  admin page                             │
 └───────────────┬───────────────┘             └───────────────▲────────────────────────┘
                 │ UDP (the match)                              │ every second: "what should I run?"
                 ▼                                              │
        ┌────────────────────────────────────────┐              │
        │ Server machines (Windows, or Linux     │──────────────┘
        │ with Wine): one dedicated match server │
        │ per match, no graphics card needed     │
        └────────────────────────────────────────┘
```

## Install

You need your own copy of Quantum League (game build 6540531). Get the downloads from [Releases](../../releases).

### To play

1. Download **`QuantumLeague-Revival-*.zip`** (Windows) or **`QuantumLeague-Revival-*-linux.tar.gz`** (Linux) and unpack it.
2. Start **QuantumLeague-Revival**. On Linux, the first PLAY also downloads Proton (about 500 MB).
3. Type the address your host gave you, pick a name and press **PLAY**.

### To host on Windows

1. Download **`QuantumLeague-SelfHost-Server-*.zip`** and unpack it to a simple folder, like `C:\QuantumLeague`.
2. Double-click **`Install.bat`**. It finds your game, gets anything that's missing, and asks:
   - a name for your community;
   - whether other PCs may join: **y** if anyone else will play on it (on your PC or a VPS), **n** to try it on this PC alone;
   - whether to start with Windows.
3. Double-click **`Start.bat`**.
4. Open `http://127.0.0.1:8090/admin` and make your admin account. Do it right away.
5. Players connect to your PC's address. The installer shows the one for your own network.

Can't connect from another PC? If it has its own firewall (ESET, Norton...), allow incoming **TCP 8090** and
**UDP 17800-17863** in it too.

### To host on Linux

Ubuntu, Debian, Fedora or Arch, with your game copy already on the machine:

```
sudo sh setup/install-linux.sh --game /path/to/TimeWatch --open
```

Open the link it shows at the end and make your admin account. The full guide is [`SELF-HOSTING.md`](SELF-HOSTING.md).

### Updating your server

Your players, ratings and settings stay through an update. They live in `backend/data`.

**Windows**

1. Double-click **`Stop.bat`** in your server folder.
2. Copy the **`backend\data`** folder somewhere safe, as a backup.
3. Download the new **`QuantumLeague-SelfHost-Server-*.zip`** and unpack it.
4. Copy everything **inside** the new folder over your old server folder, and say yes to replacing the files.
5. Double-click **`Start.bat`**.

A PC that only runs matches (set up with `Install-Server.bat`) updates the same way.

**Linux**

1. Stop it: `sudo systemctl stop ql-agent ql-backend` (without services: `sh setup/stop.sh`).
2. Copy `backend/data` somewhere safe, as a backup.
3. Unpack the new kit and copy everything **inside** it over your old server folder.
4. Start it again: `sudo systemctl start ql-backend ql-agent` (without services: `sh setup/start.sh`).

Running the installer again (`Install.bat`, or `install-linux.sh`) also works and keeps your data. Do it when the
release notes say so.

## Keep your home address private

Hosting at home normally means giving players your home internet address (your IP). You don't have to:

| | Good for | What it does |
|---|---|---|
| **[Tailscale](https://tailscale.com/) or [Radmin VPN](https://www.radmin-vpn.com/)** | Friends you trust | Puts you all on one private network. You give out its address instead of yours, and open no ports on your router. Radmin VPN is Windows only. |
| **A hosting provider** (a rented server or VPS) | A public server | The server isn't in your home at all, so players only ever see the provider's address. |

A private network keeps your address away from strangers, but not completely from the people you invite: it often connects
PCs directly, so someone in it could still look yours up. For people you don't know, rent a server.

How to set it up: [**Keep your home address private**](SELF-HOSTING.md#keep-your-home-address-private).

## Before you go public

Friends on your own network, or on a private one, are fine as it is. Before you post your address anywhere:

- [ ] **Don't host a public server on your home PC.** Players can see the address of the machine their match runs on.
- [ ] **Hosting at home for friends? Use [Tailscale](https://tailscale.com/) or [Radmin VPN](https://www.radmin-vpn.com/)** instead of
      giving out your home address. For a public server, use a hosting provider.
- [ ] **Put HTTPS in front of the backend** (Cloudflare, Caddy or nginx) and turn plain HTTP off for other PCs
      (`"remoteHttp": "deny"`). Cloudflare also hides the backend's address.
- [ ] **Put match servers behind game DDoS protection,** like X4B. Cloudflare's normal proxy does **not** cover matches.
- [ ] **Close every port you don't need.**
- [ ] **Use a long admin password,** and put a second lock on the admin page (`adminNetworks`, or Cloudflare Access).
- [ ] **Give each server machine its own credential,** then switch the old shared key off.
- [ ] **Back up `backend/data`.**

How to do each one: [**Before you go public**](SELF-HOSTING.md#6-before-you-go-public) and
[**SECURITY-DEPLOYMENT.md**](SECURITY-DEPLOYMENT.md).

## Security

A security review in December 2026 led to these changes. Everything is covered by tests.

| Area | What changed |
|---|---|
| **HTTPS** | The backend can serve HTTPS itself or sit behind Cloudflare, Caddy or nginx. `remoteHttp` decides who may still use plain HTTP: `allow`, `private` (home and VPN networks) or `deny`. Tested with real games: a full match ran with the backend on HTTPS only. |
| **Proxies** | `X-Forwarded-For` and `X-Forwarded-Proto` count only from the proxies listed in `trustedProxies`, so players can't fake their address or claim HTTPS. |
| **Server machines** | Each has its own credential, enrolled with a one-time code from the admin page. The backend keeps only a hash. A machine can be removed at once, and closes its matches. Machines on the old shared key move over by themselves; then switch the key off. New installs have no shared key. |
| **What machines report** | Addresses, ports, match states and player lists are checked, and a machine can only touch its own matches. |
| **Sign-ins** | *Sign out* in the launcher and on the admin page now ends the sign-in on the server, not only on the PC. Launcher sign-ins end after 180 days unused (`launcherIdleDays`). Sign-in codes stay single-use for 30 minutes. |
| **Rate limits** | Code guessing is also limited across all addresses together, and admin logins per account. Memory use is bounded. |
| **Admin page** | Can be limited to your own networks (`adminNetworks`). Has a Content-Security-Policy that lets only its own script run, plus Referrer-Policy. |
| **Launcher** | Falls back to plain HTTP by itself only for this PC and home or VPN addresses, and never follows redirects. Certificates are always checked. |
| **Installers** | Linux checks Node.js against nodejs.org's checksum instead of running a downloaded setup script, and its services run with fewer rights. On Windows, start at boot locks the folder to administrators, and failures are reported. Both refuse plain HTTP to an internet backend unless you allow it. |
| **Releases** | `setup/release-manifest.py` writes `SHA256SUMS` and a manifest (commit, tools, packages). CI runs the tests with read-only rights. |

Hosts: read [SECURITY-DEPLOYMENT.md](SECURITY-DEPLOYMENT.md), which also explains moving from the shared key. Report a
problem privately: [SECURITY.md](SECURITY.md).

You need your **own copy of the game**. No game files are in this repository or in any release, and nothing built
from it may include them.

## Tests

    node --test backend/test/backend.test.mjs        # backend: matchmaking, parties, rooms, accounts, bans, admins
    node --test backend/test/security.test.mjs       # https, proxies, server machine credentials, sign-out, limits, admin page
    node test/e2e.mjs [casual1 casual2 ranked1 ranked2 party2 forfeit leave]   # real matches, hidden game copies (Windows)
    # through https: QL_E2E_URL=https://<address of a tunnel to 127.0.0.1:8099> node test/e2e.mjs casual1

## Honest limits

- Plain HTTP until you put Cloudflare or another proxy in front of it ([how](SELF-HOSTING.md#6-before-you-go-public)).
- The game's own friend list and invite button use Steam and stay empty: friends and parties live in the launcher.
- Weapon skins in matches are the defaults; characters and character skins are the player's own.
- Only game build 6540531 (1.1965.99641) works.

## Contributing

Anyone can open an issue or pull request. Merging needs an approved contributor (by GitHub account ID), signed
commits that show **Verified**, passing checks and the owner's review. Nothing is merged automatically. See
[CONTRIBUTING.md](CONTRIBUTING.md). Using, building and hosting the project need none of this.

## License

GPL-3.0 (see [`LICENSE`](LICENSE)). Keep [`CREDITS.md`](CREDITS.md) when you fork and add your own names to it.
