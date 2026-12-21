#!/bin/bash
cd "$(dirname "$0")" || exit 1
export PORT=34570
export HOST=127.0.0.1
export NODE_ENV=production
# Keep runtime secrets in deploy/.env (mode 0600); app.js loads it before SSR starts.
NODE_BIN="$(ls -d /opt/alt/alt-nodejs*/root/usr/bin/node 2>/dev/null | sort -V | tail -1)"
[ -z "$NODE_BIN" ] && NODE_BIN="$(command -v node)"
exec "$NODE_BIN" app.js >> server.log 2>&1
