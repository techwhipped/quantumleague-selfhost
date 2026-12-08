#!/bin/sh
# Quantum League Self-Host on Linux (Ubuntu, Debian, Fedora, Arch). The backend runs on Node.js; match servers are the Windows game under
# Wine on a hidden virtual display (no graphics card needed). You need your own copy of the game (the TimeWatch folder from Steam).
#
#   sh setup/install-linux.sh --game /path/to/TimeWatch [--name "My League"] [--open] [--capacity 4]
#   sh setup/install-linux.sh --machine --backend https://ADDRESS --code CODE --game /path/to/TimeWatch     (match servers only)
#   --code CODE       a one-time code from the community's admin page (Server machines > Add a machine); --key KEY: the old shared key
#   --allow-http      let this machine use a plain http:// backend over the internet (unsafe: its credential can be read on the way)
#   --port NUMBER     the backend's port (default: 8090, or the one you set before)
#   --address IP      what players connect to for matches (default: this machine's address as the backend sees it)
#   --no-service      do not install the services that start it at boot (use start.sh / stop.sh)
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
GAME=""; NAME=""; OPEN=0; MACHINE=0; BACKEND=""; KEY=""; CODE=""; ALLOWHTTP=0; ADDRESS=""; CAPACITY=""; PORT=""; SERVICE=1
while [ $# -gt 0 ]; do
  case "$1" in
    --game) GAME=$2; shift 2 ;; --name) NAME=$2; shift 2 ;; --open) OPEN=1; shift ;; --machine) MACHINE=1; OPEN=1; shift ;;
    --backend) BACKEND=$2; shift 2 ;; --key) KEY=$2; shift 2 ;; --code) CODE=$2; shift 2 ;; --allow-http) ALLOWHTTP=1; shift ;; --address) ADDRESS=$2; shift 2 ;; --capacity) CAPACITY=$2; shift 2 ;; --port) PORT=$2; shift 2 ;;
    --no-service) SERVICE=0; shift ;; *) echo "Unknown option: $1"; exit 2 ;;
  esac
done
say() { printf '\033[36m%s\033[0m\n' "$*"; }
die() { printf '\033[31m%s\033[0m\n' "$*"; exit 1; }
SUDO=""; [ "$(id -u)" -ne 0 ] && SUDO="sudo"
RUN_USER=${SUDO_USER:-$(id -un)}; RUN_HOME=$(getent passwd "$RUN_USER" | cut -d: -f6)

say "Quantum League Self-Host (Linux)"
[ -f "$ROOT/client/QLClient.dll" ] || [ -f "$ROOT/client/out/QLClient.dll" ] || die "client/QLClient.dll is missing: use a ready-made server kit."

# ---- packages: Node.js 20+, Wine (64-bit), Xvfb ----
# Node.js: the system's own if it is 20 or newer, else the official build from nodejs.org for this folder only (runtime/node), checked against the
# checksum nodejs.org publishes. Nothing downloaded is run as a script.
NODE=""
for n in "$ROOT/runtime/node/bin/node" "$(command -v node 2>/dev/null || true)"; do
  [ -n "$n" ] && [ -x "$n" ] && [ "$("$n" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge 20 ] && { NODE=$n; break; }
done
own_node() {
  case "$(uname -m)" in x86_64|amd64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; *) die "No Node.js build for $(uname -m): install Node.js 20+ yourself." ;; esac
  site=https://nodejs.org/dist/latest-v22.x; tmp=$(mktemp -d)
  curl -fsSL --proto '=https' --tlsv1.2 "$site/SHASUMS256.txt" -o "$tmp/sums" || die "Node.js could not be downloaded."
  line=$(grep -E " node-v[0-9.]+-linux-$arch\.tar\.xz\$" "$tmp/sums" | head -1); [ -n "$line" ] || die "nodejs.org lists no Linux $arch build."
  file=$(echo "$line" | awk '{print $2}'); want=$(echo "$line" | awk '{print $1}')
  curl -fsSL --proto '=https' --tlsv1.2 "$site/$file" -o "$tmp/$file" || die "Node.js could not be downloaded."
  [ "$(sha256sum "$tmp/$file" | awk '{print $1}')" = "$want" ] || { rm -rf "$tmp"; die "The Node.js download does not match its checksum: not used."; }
  rm -rf "$ROOT/runtime/node"; mkdir -p "$ROOT/runtime/node"
  tar -xJf "$tmp/$file" -C "$ROOT/runtime/node" --strip-components=1 || die "Node.js could not be unpacked."
  rm -rf "$tmp"; NODE="$ROOT/runtime/node/bin/node"
}
if command -v apt-get >/dev/null 2>&1; then
  $SUDO dpkg --add-architecture i386 2>/dev/null || true
  $SUDO apt-get update -qq
  $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq xvfb curl ca-certificates xz-utils >/dev/null
  $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq wine64 >/dev/null 2>&1 || $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq wine >/dev/null
  [ -n "$NODE" ] || own_node
elif command -v dnf >/dev/null 2>&1; then
  $SUDO dnf install -y -q wine xorg-x11-server-Xvfb >/dev/null
  [ -n "$NODE" ] || { $SUDO dnf install -y -q nodejs >/dev/null || true; NODE=$(command -v node || true); }
elif command -v pacman >/dev/null 2>&1; then
  $SUDO pacman -Sy --noconfirm --needed wine xorg-server-xvfb >/dev/null
  [ -n "$NODE" ] || { $SUDO pacman -S --noconfirm --needed nodejs >/dev/null || true; NODE=$(command -v node || true); }
else die "Install Node.js 20+, Wine and Xvfb yourself, then run this again."; fi
[ -n "$NODE" ] && [ "$("$NODE" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge 20 ] || own_node
[ -x "$NODE" ] || die "Node.js did not install."
WINE=$(command -v wine64 || command -v wine || true); [ -n "$WINE" ] || die "Wine did not install."
command -v Xvfb >/dev/null || die "Xvfb did not install."
say "Node $("$NODE" -v), $($WINE --version 2>/dev/null)"

# ---- the game: your own copy ----
EXE=""
for c in "$GAME" "$GAME/TimeWatch/Binaries/Win64" "$GAME/Binaries/Win64" "$GAME/TimeWatch/TimeWatch/Binaries/Win64" \
         "$RUN_HOME/.steam/steam/steamapps/common/TimeWatch/TimeWatch/Binaries/Win64" "$RUN_HOME/.local/share/Steam/steamapps/common/TimeWatch/TimeWatch/Binaries/Win64"; do
  [ -n "$c" ] && [ -f "$c/TimeWatch-Win64-Shipping.exe" ] && { EXE="$(cd "$c" && pwd)/TimeWatch-Win64-Shipping.exe"; break; }
  [ -f "$c" ] && case "$c" in *TimeWatch-Win64-Shipping.exe) EXE="$c"; break ;; esac
done
[ -n "$EXE" ] || die "Quantum League was not found. Copy your game's TimeWatch folder to this machine and pass --game /path/to/TimeWatch"
say "Game: $EXE"

# ---- the backend (not on a machine that only runs matches) ----
cd "$ROOT"
if [ $MACHINE = 0 ]; then
  [ -n "$NAME" ] || NAME=$("$NODE" -e "try{console.log(require('./backend/data/config.json').name||'')}catch{}" 2>/dev/null || true)
  if [ -z "$NAME" ] && [ -t 0 ]; then printf 'Name of your community (Enter for "Quantum League"): '; read -r NAME; fi
  [ -n "$NAME" ] || NAME="Quantum League"
  if [ $OPEN = 0 ] && [ -t 0 ]; then printf 'Should other PCs be able to join? [y/N] '; read -r a; case "$a" in y*|Y*) OPEN=1 ;; esac; fi
  BIND=127.0.0.1; [ $OPEN = 1 ] && BIND=0.0.0.0
  [ -n "$PORT" ] || PORT=$("$NODE" -e "try{console.log(require('./backend/data/config.json').port||8090)}catch{console.log(8090)}")
  "$NODE" backend/setup.mjs --name "$NAME" --port "$PORT" --bind "$BIND"
  "$NODE" backend/make-catalog.mjs "$EXE" || die "Use your own, complete copy of the game (build 6540531)."
  BACKEND=http://127.0.0.1:$PORT; KEY=""; CODE=""   # this PC's own machine is enrolled straight into the backend below
  rm -f "$ROOT/MACHINE-ONLY.txt"
else
  [ -n "$BACKEND" ] && { [ -n "$CODE" ] || [ -n "$KEY" ]; } || die "--machine needs --backend https://ADDRESS and --code CODE (admin page: Server machines > Add a machine)."
  HOSTPART=$(echo "$BACKEND" | sed -E 's#^[a-zA-Z]+://##; s#[:/].*$##; s#^\[##; s#\]$##')
  case "$BACKEND" in
    https://*) ;;
    http://*) case "$HOSTPART" in localhost|127.*|10.*|192.168.*|172.1[6-9].*|172.2[0-9].*|172.3[01].*|100.6[4-9].*|100.[7-9][0-9].*|100.1[01][0-9].*|100.12[0-7].*) ;;
                *) [ $ALLOWHTTP = 1 ] || die "$BACKEND is plain HTTP over the internet: this machine's credential could be read on the way. Use the community's https:// address, or add --allow-http to accept that risk." ;; esac ;;
    *) die "--backend must start with https:// (or http:// on your own network)." ;;
  esac
  echo "This machine only runs matches, for a community on another PC." > "$ROOT/MACHINE-ONLY.txt"
fi

# ---- the server machine's settings ----
mkdir -p agent/data
QL_BACKEND=$BACKEND QL_KEY=$KEY QL_CODE=$CODE QL_ALLOWHTTP=$ALLOWHTTP QL_GAME=$EXE QL_BIND=$([ $OPEN = 1 ] && echo 0.0.0.0 || echo 127.0.0.1) QL_ADDRESS=$ADDRESS QL_CAP=$CAPACITY QL_WINE=$WINE "$NODE" -e "
const fs=require('fs'),f='agent/data/agent.json';let a={};try{a=JSON.parse(fs.readFileSync(f,'utf8'))}catch{}
const e=process.env;Object.assign(a,{backend:e.QL_BACKEND,game:e.QL_GAME,bind:e.QL_BIND,wine:e.QL_WINE,allowHttp:e.QL_ALLOWHTTP==='1'});
if(e.QL_CODE||e.QL_KEY){a.token='';a.code=e.QL_CODE;a.key=e.QL_KEY}
if(e.QL_ADDRESS)a.address=e.QL_ADDRESS; if(e.QL_CAP)a.capacity=Number(e.QL_CAP);
fs.writeFileSync(f,JSON.stringify(a,null,1),{mode:0o600})"
[ $MACHINE = 0 ] && { "$NODE" backend/enroll.mjs || die "The server machine on this PC could not be enrolled."; }
chmod 600 agent/data/agent.json; chmod 700 agent/data backend/data 2>/dev/null || true
[ -n "${SUDO_USER:-}" ] && chown -R "$RUN_USER" "$ROOT/agent/data" "$ROOT/backend/data" 2>/dev/null || true

# ---- firewall ----
if [ $OPEN = 1 ] && command -v ufw >/dev/null 2>&1 && $SUDO ufw status 2>/dev/null | grep -q "Status: active"; then
  [ $MACHINE = 0 ] && $SUDO ufw allow "$PORT/tcp" >/dev/null
  $SUDO ufw allow 17800:17863/udp >/dev/null
  say "Firewall (ufw): opened$([ $MACHINE = 0 ] && echo " TCP $PORT and") UDP 17800-17863"
elif [ $OPEN = 1 ] && command -v firewall-cmd >/dev/null 2>&1; then
  [ $MACHINE = 0 ] && $SUDO firewall-cmd --permanent --add-port="$PORT/tcp" >/dev/null
  $SUDO firewall-cmd --permanent --add-port=17800-17863/udp >/dev/null && $SUDO firewall-cmd --reload >/dev/null
  say "Firewall (firewalld): opened ports"
fi

# ---- start at boot: systemd services ----
if [ $SERVICE = 1 ] && command -v systemctl >/dev/null 2>&1; then
  unit() { # name description script
    $SUDO tee "/etc/systemd/system/$1.service" >/dev/null <<EOF
[Unit]
Description=$2
After=network-online.target
Wants=network-online.target

[Service]
User=$RUN_USER
WorkingDirectory=$ROOT
ExecStart=$NODE $ROOT/$3
Restart=always
RestartSec=3
KillSignal=SIGTERM
TimeoutStopSec=20
# it needs no more rights than its user: no new privileges, the system's own files read-only, private files by default
NoNewPrivileges=yes
ProtectSystem=full
UMask=0077

[Install]
WantedBy=multi-user.target
EOF
  }
  if [ $MACHINE = 0 ]; then unit ql-backend "Quantum League Self-Host backend" backend/server.mjs; fi
  unit ql-agent "Quantum League Self-Host match servers" agent/agent.mjs
  $SUDO systemctl daemon-reload
  [ $MACHINE = 0 ] && $SUDO systemctl enable --now ql-backend >/dev/null 2>&1
  $SUDO systemctl enable --now ql-agent >/dev/null 2>&1
  [ $MACHINE = 0 ] || $SUDO systemctl disable --now ql-backend >/dev/null 2>&1 || true
  [ $MACHINE = 0 ] && $SUDO systemctl restart ql-backend; $SUDO systemctl restart ql-agent
  say "Services ql-agent$([ $MACHINE = 0 ] && echo ' and ql-backend') run now and at every boot (logs: journalctl -u ql-agent -f)."
else
  say "Start it with: sh setup/start.sh     Stop it with: sh setup/stop.sh"
fi

echo
say "Done."
if [ $MACHINE = 0 ]; then
  HOST=127.0.0.1; [ $OPEN = 1 ] && HOST=$(hostname -I 2>/dev/null | awk '{print $1}'); [ -n "$HOST" ] || HOST=127.0.0.1
  CODE=$("$NODE" -p "require('./backend/data/config.json').setupCode||''")
  if [ -n "$CODE" ]; then
    say "Now open this link in a browser and pick your admin username and password:"
    echo "    http://$HOST:$PORT/admin#setup=$CODE"
    echo "  (from the internet: the same link with your public address. Setup code: $CODE. It works until your account exists, so do it now.)"
  else echo "Admin page: http://$HOST:$PORT/admin"; fi
  [ $OPEN = 1 ] && echo "For players on the internet, put https in front of it (see SECURITY-DEPLOYMENT.md): their sign-ins then cannot be read on the way."
  [ $OPEN = 1 ] && echo "Players connect their launcher to: $(hostname -I 2>/dev/null | awk '{print $1}'):$PORT  (from the internet: your public address; pass TCP $PORT and UDP 17800-17863 on to this machine)"
else
  echo "This machine shows up under Server machines on the community's admin page once it has connected."
fi
