#!/bin/bash
set -e
cd ~/flow-studio
# Backup current build (keep newest 3)
if [ -d .output ]; then
  tar -czf "backup-$(date +%Y%m%d%H%M%S).tar.gz" .output app.js package.json 2>/dev/null || true
  ls -t backup-*.tar.gz 2>/dev/null | tail -n +4 | xargs -r rm -f
fi
tar -xzf bundle.tar.gz
rm -f bundle.tar.gz
chmod +x run-server.sh ensure-running.sh worker-tick.sh
# Keep the server environment private and do not replace it during code deploys.
if [ -f .env ]; then chmod 600 .env; fi
# Restart this app only
for pid in $(pgrep -u "$USER" -f 'node app.js' 2>/dev/null); do
  if [ "$(readlink /proc/$pid/cwd 2>/dev/null)" = "$HOME/flow-studio" ]; then kill "$pid" || true; fi
done
sleep 2
# A slow start or a transient process failure must not leave the proxy without a backend.
for attempt in 1 2 3; do
  ./ensure-running.sh </dev/null
  for poll in {1..8}; do
    sleep 2
    if code=$(curl -s -o /dev/null -w '%{http_code}' -m 4 http://127.0.0.1:34570/auth) && [ "$code" = "200" ]; then
      echo "local auth: 200"
      exit 0
    fi
  done
  echo "Local health check failed on attempt $attempt (HTTP $code)"
  # Keep server logs private. Emit only a fixed error category.
  if [ -f server.log ]; then
    tail -n 30 server.log | grep -Eo 'EADDRINUSE|ENOMEM|EACCES|ENOSPC|EMFILE|ERR_MODULE_NOT_FOUND|ERR_REQUIRE_ESM|SyntaxError|ReferenceError|TypeError|RangeError|WebAssembly|out of memory|cannot allocate memory' | sort -u || true
  fi
done
exit 1
