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
# Limit restarts to this account's Node process in this exact application directory.
# Older releases kept polling after the HTTP listener closed on SIGTERM.
stopping=()
for pid in $(pgrep -u "$USER" -f 'node app.js$' 2>/dev/null); do
  if [[ /proc/$pid/cwd -ef "$PWD" ]]; then
    stopping+=("$pid")
    kill -TERM "$pid" 2>/dev/null || true
  fi
done
if (( ${#stopping[@]} )); then
  for poll in {1..8}; do
    kill -0 "${stopping[@]}" 2>/dev/null || break
    sleep 1
  done
  for pid in "${stopping[@]}"; do
    if [[ /proc/$pid/cwd -ef "$PWD" ]] && pgrep -u "$USER" -f 'node app.js$' | grep -qx "$pid"; then
      echo "Stopping a previous Scene Flow process still running after shutdown"
      kill -KILL "$pid" 2>/dev/null || true
    fi
  done
fi
# A slow start or a transient process failure must not leave the proxy without a backend.
for attempt in 1 2 3; do
  ./ensure-running.sh </dev/null
  for poll in {1..8}; do
    sleep 2
    if code=$(curl -s -o /dev/null -w '%{http_code}' -m 4 http://127.0.0.1:34570/auth) && [ "$code" = "200" ]; then
      echo "local auth: 200"
      # Read-only rollout check. A provider outage must not take down the app.
      node_bin="$(ls -d /opt/alt/alt-nodejs*/root/usr/bin/node 2>/dev/null | sort -V | tail -1)"
      if ! timeout 60 "${node_bin:-node}" app.js --check-editor-images 2>/dev/null; then
        echo "Editor image recovery: readiness not confirmed"
      fi
      # Run once after the app is healthy. An optional poster must not take the site offline.
      if [ ! -f .library-thumbnails-v1.done ] && [ -f .output/tools/backfill.cjs ]; then
        node_bin="$(ls -d /opt/alt/alt-nodejs*/root/usr/bin/node 2>/dev/null | sort -V | tail -1)"
        if timeout 300 "${node_bin:-node}" --env-file=.env .output/tools/backfill.cjs 2>/dev/null; then
          touch .library-thumbnails-v1.done
        else
          echo "Library thumbnails: incomplete, retry on next deploy"
        fi
      fi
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
