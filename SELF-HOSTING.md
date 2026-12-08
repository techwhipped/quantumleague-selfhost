# Self-hosting Quantum League Revival

From nothing to players in a match on your own servers.

| Step | What |
|---|---|
| 0 | [What you need](#0-what-you-need) |
| - | [Quick install](#quick-install) (everything on one machine) |
| 1 | [Your backend](#1-your-backend) |
| 2 | [Your server machines](#2-your-server-machines) (Windows or Linux) |
| 3 | [Your players' launcher](#3-your-players-launcher) |
| 4 | [Test](#4-test) |
| 5 | [Running it for real](#5-running-it-for-real) |

## 0. What you need

- Your own copy of Quantum League from Steam (every player and every server machine needs the game files, 23 GB).
- A machine for the backend (Windows or Linux), reachable by your players. The installers get
  [Node.js](https://nodejs.org) if it isn't there.
- Server machines: Windows, or Linux with Wine (the installer adds it). About **2 GB of memory per match**, no graphics
  card. A 4-core, 8 GB machine runs 2 matches at once.

## Quick install

**Windows** (backend and match servers on this PC): `Install.bat`. It finds the game in Steam and asks for:

- the community's name;
- whether other PCs may join (it opens the firewall);
- (your admin username and password are picked on the admin page, the first time you open it);
- whether to start with Windows.

On a fresh PC it also installs the Visual C++ and DirectX parts the game needs, from Microsoft.

Then `Start.bat`; `Stop.bat` stops everything.

**Linux:**

```
sudo sh setup/install-linux.sh --game /path/to/TimeWatch --open
```

It installs Node.js, Wine and Xvfb, sets up the backend and the match servers as services (`ql-backend`, `ql-agent`)
that run at boot, opens the firewall (ufw or firewalld) and prints the address for your players. Logs:
`journalctl -u ql-agent -f`, `backend/data/backend.log`, `agent/data/agent.log`, and the last 10 matches in `agent/data/match-logs`. Without systemd: `--no-service`,
then `sh setup/start.sh` / `sh setup/stop.sh`.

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


## 1. Your backend

`node backend/setup.mjs --name "My League" --bind 0.0.0.0` and `node backend/make-catalog.mjs "path to
TimeWatch-Win64-Shipping.exe"` (once; the second reads the item list from your own game copy), then
`node backend/server.mjs`.

- Data: `backend/data` (players, results, `config.json`). Back it up.
- Admin page: `http://127.0.0.1:8090/admin`. The first time, it asks you to pick your admin username and
  password. From another PC, use the link with the setup code that the installer shows at the end. Change your username and password, and add or remove admins, under **Settings**.
- From the admin page:
  - see live matches by mode, and end or close any of them;
  - pause server machines;
  - find players, ban them (with a reason they see), or give them a sign-in code;
  - set the news and the links players see in the launcher.
- Ports: **TCP 8090** (players' launchers and games, server machines). Another port: `Install.bat -Port 8190`, or
  `--port 8190` on Linux.

## 2. Your server machines

A server machine asks the backend every second what to run, starts one dedicated match server per match (a copy of the
game with no player, screen or sound), watches it and closes it when the match is over. The backend's own PC can be
one (the quick install does that); any number of others can join.

**Windows:** `Install-Server.bat`. It asks for:

- the community's address (`https://play.example.com`, or `http://ADDRESS:8090` on your own network);
- a one-time code from the admin page (**Server machines > Add a machine**). The machine gets its own credential from it.
  See [SECURITY-DEPLOYMENT.md](SECURITY-DEPLOYMENT.md#4-server-machines-one-credential-each);
- the address players should use to reach this PC;
- whether to start at boot (a scheduled task that runs before anyone signs in).

**Linux:**

```
sudo sh setup/install-linux.sh --machine --backend https://play.example.com --code CODE --game /path/to/TimeWatch [--address PUBLIC-IP]
```

- Ports: **UDP 17800 and up**, one per match (17800-17863 are opened).
- `agent/data/agent.json`:
  - `capacity`: matches at once;
  - `address`: what players connect to;
  - `firstPort`;
  - `game`;
  - Linux: `wine`, `winePrefix`, `display`.

## 3. Your players' launcher

Players install **Quantum League Revival** (Releases), type your address (`ADDRESS:8090`) or open your invite link
`quantumleague-selfhost://connect/ADDRESS:8090` (the launcher's Server browser copies it), pick a name and press Play.
There are no passwords: the launcher stays signed in, and a one-time code (Settings) moves an account to another PC.

## 4. Test

1. Open the admin page: your server machine shows under **Server machines** as *Running*.
2. Two launchers (a second one on the same PC: `Player-2.bat` in a source checkout) with two names, both press PLAY,
   then 1v1 in the game: a match shows under **Live matches** within seconds and both games join it.
3. `node test/e2e.mjs` plays every mode with hidden game copies (Windows, about 10 GB of free memory for duos).

## 5. Running it for real

- Open TCP 8090 on the backend and UDP 17800+ on every server machine, in your router or your provider's firewall.
- Back up `backend/data`.
- Watch `backend/data/backend.log` and `agent/data/agent.log`.

## 6. Before you go public

A public game server gets attacked sooner or later. Yours has two halves, and they need **different** protection:

| | What it carries | Port | Protect it with |
|---|---|---|---|
| **Backend** | Accounts, matchmaking, the admin page | TCP 8090 (web traffic) | Cloudflare (free) |
| **Match servers** | The matches themselves | UDP 17800 and up | Game DDoS protection, like X4B |

Cloudflare's normal proxy and tunnels only carry web traffic, so they can't protect matches. (Its Spectrum product can
carry UDP, on an Enterprise plan.)

### Where to host

Use a rented server, not your home PC. Every player's game connects straight to the match server, so its address can't be
kept secret from them, and an attack on it would take your home internet down too. Many providers include some DDoS
protection: ask whether it covers **UDP game traffic**.

Keep nothing personal on that machine, and keep its system updated.

Best is two machines: the backend on one, matches on another (`Install-Server.bat`, or `--machine` on Linux). Then an
attack on a match doesn't take your accounts and matchmaking down with it.

### Keep your home address private

Playing with friends from your own PC? A private network (a VPN between your PCs) saves you from giving out your home
address and from opening ports on your router.

1. Everyone installs the same one: **[Tailscale](https://tailscale.com/)** (Windows and Linux) or
   **[Radmin VPN](https://www.radmin-vpn.com/)** (Windows only).
2. Put all the PCs on one network. Tailscale: invite your friends, or share only the server's PC with them. Radmin VPN:
   make a network and give your friends its name and password.
3. On the server, run the installer and answer **y** to "Should other PCs be able to join?".
4. Friends type the server's **private network** address in their launcher: Tailscale shows one that starts with `100.`,
   Radmin VPN one that starts with `26.`. Add `:8090` at the end.
5. Don't forward any ports on your router. In `agent/data/agent.json`, leave `address` empty: matches then use the same
   private address.

Anyone on that network can reach the other PCs on it, and could look up their real addresses, because these tools often
connect PCs directly. Invite only people you trust. For a public server, use a hosting provider.

We haven't tested these two ourselves yet: play a match before you invite everyone.

### The backend, behind Cloudflare

A **Cloudflare Tunnel** is the safest way: it connects out from your server, so you open no port for the backend at all.
You need a domain that uses Cloudflare.

1. On the backend's machine, install `cloudflared` and make a tunnel in Cloudflare's dashboard. Point a name like
   `play.example.com` at `http://127.0.0.1:8090`.
2. In `backend/data/config.json`, set these two, so that only the tunnel reaches the backend and it sees players' real
   addresses:

   ```json
   "bind": "127.0.0.1",
   "trustedProxies": ["127.0.0.1", "::1"],
   "remoteHttp": "deny"
   ```

   List in `trustedProxies` only a proxy or tunnel that runs on that same machine. Read
   [SECURITY-DEPLOYMENT.md](SECURITY-DEPLOYMENT.md#2-decide-who-may-use-plain-http) before setting `remoteHttp`.
3. In `agent/data/agent.json` on **every** match server, set `address` to what players use for matches: that machine's
   public address, or the one your DDoS protection gave you. Without it, players are sent to Cloudflare for their match
   and can't join.

   ```json
   "bind": "0.0.0.0",
   "address": "203.0.113.10"
   ```
4. Restart both, and remove the rule that lets TCP 8090 in (Windows: *Quantum League Self-Host (backend)*).
   Match servers on other machines connect to `https://play.example.com`.
5. Test a full match from another network **before** you invite people. Players now type `play.example.com`.

Running the installer again can undo steps 2 and 4: check them after every update.

**Cloudflare settings**

- **Don't** turn on challenges, Bot Fight Mode or "Under Attack" mode for the whole site. Launchers and games aren't
  browsers, can't pass the check, and everyone is locked out.
- **Do** lock the admin page: in **Zero Trust > Access**, protect the paths `/admin` and `/api/admin` so that only your
  email gets in.
- **Do** add a rate limit on `/api/register` and `/api/login`.
- Keep caching at its default.

### Match servers, behind X4B (or something like it)

Pick a service that filters **UDP game traffic**. With [X4B](https://www.x4b.net/) or a similar service:

1. Order protection close to your server, or everyone's ping goes up.
2. Forward the **same** UDP ports to your server: start at 17800, one port per match (`capacity` in `agent.json`).
   With `capacity` 4, that's 17800 to 17803.
3. Put the protected address in `address` in `agent/data/agent.json`, and restart.
4. In your server's firewall, allow those UDP ports **only from the protection service's addresses**. Otherwise anyone
   who finds the real address goes around it.
5. If your real address was ever public, ask your provider for a new one. Old addresses stay known.
6. Play a full match through it.

This setup hasn't been tested with every service: start with the shortest plan you can.

### Close what you don't need

| Port | Who needs it |
|---|---|
| UDP 17800 and up, one per match | Everyone, or only your DDoS protection |
| TCP 8090 | Nobody, with a tunnel |
| SSH (22) or Remote Desktop (3389) | Only you: limit it to your own address or a VPN |

For SSH, use keys and turn passwords off. Never leave Remote Desktop open to the internet.

### Admin accounts

- Make yours right after installing, and don't share the setup link.
- Use a long password you don't use anywhere else, and give each admin their own account.
- Each server machine has its own credential: remove a machine you no longer use (**Server machines > Enrolled
  machines**), and switch the old shared key off once every machine is updated.
- Read [SECURITY-DEPLOYMENT.md](SECURITY-DEPLOYMENT.md): https, who may use plain HTTP, and keeping the admin page to
  your own network.

### Back up, and have a plan

- Copy `backend/data` somewhere else every day, and keep it private: it holds your players' accounts. Players have no
  passwords, so if it's lost, so are they.
- Getting flooded with new accounts? Turn off **New players may create accounts** (admin page > Settings).
- A match server under attack? **Pause** it (admin page > Server machines); new matches go to your other machines.
