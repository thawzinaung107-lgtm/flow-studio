#!/bin/bash
cd "$(dirname "$0")" || exit 1
SECRET="$(grep -E '^LOVABLE_CRON_SECRET=' .env | head -1 | cut -d= -f2- | tr -d '"')"
[ -z "$SECRET" ] && exit 0
curl -s -m 50 -X POST -H "Authorization: Bearer $SECRET" http://127.0.0.1:34570/api/public/worker/tick >> worker.log 2>&1
echo " $(date '+%F %T')" >> worker.log
