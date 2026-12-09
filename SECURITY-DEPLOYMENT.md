# Running a community securely

This page is for hosts whose players connect over the internet. On one PC, or on your own home network or VPN, the
defaults are fine.

## 1. Put https in front of the backend

Over plain `http://`, anyone between a player and your server can read their sign-in, and the same goes for your admin
password and your server machines' credentials. With https they can't.

Pick **one** of these three ways.

### A. A Cloudflare Tunnel (no open port)

Follow [The backend, behind Cloudflare](SELF-HOSTING.md#the-backend-behind-cloudflare). Then in `backend/data/config.json`:

```json
"bind": "127.0.0.1",
"trustedProxies": ["127.0.0.1", "::1"],
"remoteHttp": "deny"
```

### B. A reverse proxy on the same machine (Caddy, nginx)

With Caddy and a domain that points to your server, Caddy gets and renews the certificate by itself:

```
play.example.com {
    reverse_proxy 127.0.0.1:8090
}
```

With nginx, also pass on who the player is and that they used https:

```
location / {
    proxy_pass http://127.0.0.1:8090;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

Use the same `config.json` settings as in A.

### C. https straight from the backend

If you already have a certificate and its key (PEM files, for example from Let's Encrypt):

```json
"bind": "0.0.0.0",
"tls": { "cert": "/etc/letsencrypt/live/play.example.com/fullchain.pem", "key": "/etc/letsencrypt/live/play.example.com/privkey.pem" },
"remoteHttp": "deny"
```

The backend then speaks only https on its port, and you restart it after each certificate renewal.

### What players type

Players type `play.example.com`. The launcher tries `https://` first. It falls back to plain HTTP by itself only for
this PC and for home or VPN addresses (`192.168.x.x`, `10.x.x.x`, `100.64.x.x` and up for Tailscale). For an internet
address without https, the player has to type `http://` on purpose.

Certificates are always checked. An invalid one is refused, and the launcher doesn't silently switch to http instead.

## 2. Decide who may use plain HTTP

`remoteHttp` in `backend/data/config.json`:

| Value | Plain HTTP is accepted from |
|---|---|
| `"allow"` | Everyone. This is how older versions worked, and it stays that way until you change it. The backend warns at every start. |
| `"private"` | This PC, home networks and Tailscale. Add other networks in `"httpNetworks"`, for example `["26.0.0.0/8"]` for Radmin VPN. |
| `"deny"` | This PC only. Everyone else must use https. |

Only `ql.json`, the address check the launcher uses to find a community, answers anyone. Signing in, the admin page,
games and match servers all follow this rule.

> **Tested:** the game reaches a community over https. On 12-08, players' games and a match server played a full match
> through a Cloudflare Tunnel, with the backend set to `"deny"`. The certificate must be a real one (Cloudflare, Let's
> Encrypt, Caddy): a self-made certificate is refused. Play one match through your own https address before you set
> `"deny"`.
>
> To test it without a domain, run `cloudflared tunnel --url http://127.0.0.1:8099` and use the address it prints as
> `QL_E2E_URL` in `node test/e2e.mjs casual1` (see the top of that file). The address is public while it runs.

## 3. Trusted proxies

`"trustedProxies"` lists the proxies whose `X-Forwarded-For` and `X-Forwarded-Proto` headers the backend believes.
List only proxies on the same machine or ones you run. Headers from anyone else are ignored, so a player can't pretend
to be on your PC or to use https.

The older `"trustProxy": true` still means "a proxy on this machine".

## 4. Server machines: one credential each

Every server machine now has its own credential. Only its hash is kept on the backend (`backend/data/machines.json`).
You can remove one machine without touching the others.

- **This PC:** the installer enrolls it directly. Nothing to copy.
- **Another PC:** on the admin page, go to **Server machines > Add a machine > Make a code**. The code works once, for 30
  minutes. Then run:
  - Windows: `Install-Server.bat`, and give it the code, or run `Install.bat -Machine -Backend https://play.example.com -Code ABCD-EFGH-JKLM`
  - Linux: `sudo sh setup/install-linux.sh --machine --backend https://play.example.com --code ABCD-EFGH-JKLM --game /path/to/TimeWatch`
- **Remove a machine:** go to **Server machines > Enrolled machines > Remove**. Its credential stops working at once and
  its matches close.
- **Replace a machine's credential:** remove it, then enroll it again with a new code.

A machine refuses to send its credential over plain HTTP to an internet address unless you say so (`--allow-http`,
`-AllowHttp` or `"allowHttp": true` in `agent.json`). It never follows redirects.

### Moving from the shared key

Communities set up before this change used one shared key for all machines.

1. Update the backend. Machines that still use the shared key keep working. Each one gets its own credential the next
   time it connects.
2. Update every server machine, by copying the new files and restarting it. An updated machine starts using its own
   credential, and from then on the shared key no longer works for it.
3. On the admin page, under **Server machines > The old shared key**, check that no machine is marked *uses the shared
   key*, then select **Switch it off**.

New installs don't have a shared key at all.

## 5. The admin page

- Limit it to your own networks with `"adminNetworks"`, for example `["100.64.0.0/10"]` for Tailscale. The backend's
  own PC always gets in. Everyone else gets "not found". Behind Cloudflare you can use Zero Trust Access as well (see
  [SELF-HOSTING.md](SELF-HOSTING.md#the-backend-behind-cloudflare)).
- The first admin account still needs the backend's own PC or the setup code. Through a proxy, the request counts as
  coming from another PC, so the setup code is needed.
- *Sign out* now ends the sign-in on the backend too. Admin sign-ins end after 12 hours.

## 6. Players' sign-ins

| | Ends |
|---|---|
| Launcher | After 180 days unused (`"launcherIdleDays"`). Set `"launcherMaxDays"` to also end it that many days after it was made. |
| Game | 7 days after the launcher made it, and whenever a new game starts. |
| Sign-in code | Once used, or after 30 minutes. Wrong codes are limited per address and for all addresses together. |

*Sign out* in the launcher ends the sign-in on the backend and gives the player a code to sign back in.

There are no passwords. A player who lost their launcher's sign-in asks an admin for a code (**Players > Sign-in
code**).

## 7. Installing safely

- **Node.js:** downloaded from nodejs.org and checked against the checksum nodejs.org publishes, on Windows and on Linux.
  Nothing downloaded is run as a script.
- **Windows parts** (Visual C++, DirectX) come from Microsoft and are checked for Microsoft's signature before they run.
- **Start at boot on Windows** runs as SYSTEM. The installer then lets only administrators change the folder, because
  SYSTEM runs the scripts in it. To update, copy the new files as an administrator.
- **Linux services** run as the installing user, not root. They have no new privileges, can't change the system's own
  files, and create private files.
- **Firewall rules** are added only when you choose to let other PCs in. Running the installer again replaces them
  instead of adding copies.
  - Windows: to remove them, delete the rules named *Quantum League Self-Host* in Windows Defender Firewall.
  - Linux: `sudo ufw delete allow 8090/tcp` and `sudo ufw delete allow 17800:17863/udp`.

## 8. Release files

Each release lists the SHA-256 of every file (`SHA256SUMS`) and a `release-manifest.json`. The manifest records the
commit, the build tools and the launcher's packages, and `setup/release-manifest.py` makes both.

To check a download:

- Windows: `Get-FileHash QuantumLeague-Revival-1.0.2.zip -Algorithm SHA256`
- Linux: `sha256sum -c SHA256SUMS`

Compare the result with the release page.

A matching checksum only shows the file arrived as published. It doesn't show the file is safe, or that it was built
from this source: the builds aren't reproducible yet. Signing the manifest with a maintainer key is planned and not
done yet.
