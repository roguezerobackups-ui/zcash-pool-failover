#!/bin/bash
# Quick health view (no secrets printed).
cd /opt/rogue-pool 2>/dev/null || exit 1
echo "role: $(cat /run/rogue-pool/role.json 2>/dev/null)"
docker compose --profile active ps --format '{{.Name}} {{.Status}}'
pw=$(cat secrets/zebra_rpc_password)
curl -s -m 5 -u "pool:$pw" -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getblockchaininfo","params":[]}' http://127.0.0.1:8232 | python3 -c 'import json,sys;r=json.load(sys.stdin)["result"];print("zebra height",r["blocks"],"progress %.4f"%r["verificationprogress"])' 2>/dev/null || echo "zebra: starting"
docker exec zcash-postgres psql -U miningcore -d miningcore -Atc "select 'pg in_recovery='||pg_is_in_recovery(), coalesce((select status from pg_stat_wal_receiver),'-')" 2>/dev/null
journalctl -u rogue-failover-agent -n 5 --no-pager 2>/dev/null
