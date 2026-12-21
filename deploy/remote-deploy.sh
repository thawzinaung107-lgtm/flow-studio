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
./ensure-running.sh
sleep 5
code=$(curl -s -o /dev/null -w '%{http_code}' -m 15 http://127.0.0.1:34570/auth)
echo "local auth: $code"
test "$code" = "200"
