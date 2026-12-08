#!/bin/sh
# Starts the backend (unless this machine only runs matches) and the match servers in the background, without systemd.
ROOT=$(cd "$(dirname "$0")/.." && pwd); cd "$ROOT"
mkdir -p backend/data agent/data
if [ ! -f MACHINE-ONLY.txt ] && ! pgrep -f "$ROOT/backend/server.mjs" >/dev/null; then nohup node "$ROOT/backend/server.mjs" >> backend/data/console.log 2>&1 & sleep 2; fi
pgrep -f "$ROOT/agent/agent.mjs" >/dev/null || nohup node "$ROOT/agent/agent.mjs" >> agent/data/console.log 2>&1 &
sleep 3; tail -n 2 agent/data/agent.log 2>/dev/null; echo "Running."
