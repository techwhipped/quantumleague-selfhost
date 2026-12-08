#!/bin/sh
# Stops what start.sh started (the agent closes its match servers on the way out).
ROOT=$(cd "$(dirname "$0")/.." && pwd)
pkill -TERM -f "$ROOT/agent/agent.mjs" 2>/dev/null; sleep 3
pkill -TERM -f "$ROOT/backend/server.mjs" 2>/dev/null
echo "Stopped."
