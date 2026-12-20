#!/bin/bash
APP_DIR="$(cd "$(dirname "$0")" && pwd)"
code="$(curl -s -m 8 -o /dev/null -w '%{http_code}' http://127.0.0.1:34570/auth 2>/dev/null)"
if [ "$code" = "200" ]; then exit 0; fi
for pid in $(pgrep -u "$USER" -f 'node app.js' 2>/dev/null); do
  if [ "$(readlink /proc/$pid/cwd 2>/dev/null)" = "$APP_DIR" ]; then kill "$pid" 2>/dev/null; fi
done
sleep 1
nohup "$APP_DIR/run-server.sh" >/dev/null 2>&1 &
