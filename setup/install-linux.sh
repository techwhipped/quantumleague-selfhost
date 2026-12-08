#!/bin/sh
# Quantum League Self-Host on Linux (Ubuntu, Debian, Fedora, Arch). The backend runs on Node.js; match servers are the Windows game under
# Wine on a hidden virtual display (no graphics card needed). You need your own copy of the game (the TimeWatch folder from Steam).
#
#   sh setup/install-linux.sh --game /path/to/TimeWatch [--name "My League"] [--open] [--capacity 4]
#   sh setup/install-linux.sh --machine --backend http://ADDRESS:8090 --key KEY --game /path/to/TimeWatch     (match servers only)
#   --port NUMBER     the backend's port (default: 8090, or the one you set before)
#   --address IP      what players connect to for matches (default: this machine's address as the backend sees it)
#   --no-service      do not install the services that start it at boot (use start.sh / stop.sh)
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
GAME=""; NAME=""; OPEN=0; MACHINE=0; BACKEND=""; KEY=""; ADDRESS=""; CAPACITY=""; PORT=""; SERVICE=1
while [ $# -gt 0 ]; do
  case "$1" in
    --game) GAME=$2; shift 2 ;; --name) NAME=$2; shift 2 ;; --open) OPEN=1; shift ;; --machine) MACHINE=1; OPEN=1; shift ;;
    --backend) BACKEND=$2; shift 2 ;; --key) KEY=$2; shift 2 ;; --address) ADDRESS=$2; shift 2 ;; --capacity) CAPACITY=$2; shift 2 ;; --port) PORT=$2; shift 2 ;;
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
need_node=1
if command -v node >/dev/null 2>&1 && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 20 ]; then need_node=0; fi
if command -v apt-get >/dev/null 2>&1; then
  $SUDO dpkg --add-architecture i386 2>/dev/null || true
  $SUDO apt-get update -qq
  $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq xvfb curl ca-certificates >/dev/null
  $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq wine64 >/dev/null 2>&1 || $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq wine >/dev/null
  if [ $need_node = 1 ]; then curl -fsSL https://deb.nodesource.com/setup_22.x | $SUDO bash - >/dev/null && $SUDO apt-get install -y -qq nodejs >/dev/null; fi
elif command -v dnf >/dev/null 2>&1; then
  $SUDO dnf install -y -q wine xorg-x11-server-Xvfb >/dev/null
  [ $need_node = 1 ] && $SUDO dnf install -y -q nodejs >/dev/null
elif command -v pacman >/dev/null 2>&1; then
  $SUDO pacman -Sy --noconfirm --needed wine xorg-server-xvfb >/dev/null
  [ $need_node = 1 ] && $SUDO pacman -S --noconfirm --needed nodejs >/dev/null
else die "Install Node.js 20+, Wine and Xvfb yourself, then run this again."; fi
command -v node >/dev/null || die "Node.js did not install."
WINE=$(command -v wine64 || command -v wine || true); [ -n "$WINE" ] || die "Wine did not install."
command -v Xvfb >/dev/null || die "Xvfb did not install."
say "Node $(node -v), $($WINE --version 2>/dev/null)"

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
  [ -n "$NAME" ] || NAME=$(node -e "try{console.log(require('./backend/data/config.json').name||'')}catch{}" 2>/dev/null || true)
  if [ -z "$NAME" ] && [ -t 0 ]; then printf 'Name of your community (Enter for "Quantum League"): '; read -r NAME; fi
  [ -n "$NAME" ] || NAME="Quantum League"
  if [ $OPEN = 0 ] && [ -t 0 ]; then printf 'Should other PCs be able to join? [y/N] '; read -r a; case "$a" in y*|Y*) OPEN=1 ;; esac; fi
  BIND=127.0.0.1; [ $OPEN = 1 ] && BIND=0.0.0.0
  [ -n "$PORT" ] || PORT=$(node -e "try{console.log(require('./backend/data/config.json').port||8090)}catch{console.log(8090)}")
  node backend/setup.mjs --name "$NAME" --port "$PORT" --bind "$BIND"
  node backend/make-catalog.mjs "$EXE" || die "Use your own, complete copy of the game (build 6540531)."
  KEY=$(node -p "require('./backend/data/config.json').agentKey"); BACKEND=http://127.0.0.1:$PORT
  rm -f "$ROOT/MACHINE-ONLY.txt"
else
  [ -n "$BACKEND" ] && [ -n "$KEY" ] || die "--machine needs --backend http://ADDRESS:8090 and --key KEY (the admin page shows the key)."
  echo "This machine only runs matches, for a community on another PC." > "$ROOT/MACHINE-ONLY.txt"
fi

# ---- the server machine's settings ----
mkdir -p agent/data
QL_BACKEND=$BACKEND QL_KEY=$KEY QL_GAME=$EXE QL_BIND=$([ $OPEN = 1 ] && echo 0.0.0.0 || echo 127.0.0.1) QL_ADDRESS=$ADDRESS QL_CAP=$CAPACITY QL_WINE=$WINE node -e "
const fs=require('fs'),f='agent/data/agent.json';let a={};try{a=JSON.parse(fs.readFileSync(f,'utf8'))}catch{}
const e=process.env;Object.assign(a,{backend:e.QL_BACKEND,key:e.QL_KEY,game:e.QL_GAME,bind:e.QL_BIND,wine:e.QL_WINE});
if(e.QL_ADDRESS)a.address=e.QL_ADDRESS; if(e.QL_CAP)a.capacity=Number(e.QL_CAP);
fs.writeFileSync(f,JSON.stringify(a,null,1),{mode:0o600})"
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
NODE=$(command -v node)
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
  CODE=$(node -p "require('./backend/data/config.json').setupCode||''")
  if [ -n "$CODE" ]; then
    say "Now open this link in a browser and pick your admin username and password:"
    echo "    http://$HOST:$PORT/admin#setup=$CODE"
    echo "  (from the internet: the same link with your public address. Setup code: $CODE. It works until your account exists, so do it now.)"
  else echo "Admin page: http://$HOST:$PORT/admin"; fi
  [ $OPEN = 1 ] && echo "Players connect their launcher to: $(hostname -I 2>/dev/null | awk '{print $1}'):$PORT  (from the internet: your public address; pass TCP $PORT and UDP 17800-17863 on to this machine)"
else
  echo "This machine shows up under Server machines on the community's admin page once it has connected."
fi
