#!/bin/bash
# Lease-based failover + fencing agent. Runs on BOTH sites (SITE=orin or SITE=thor) as a systemd service.
# Rules (witness = Cloudflare Worker, an outside third party):
#   * Only the site holding the witness lease is primary: runs Miningcore (counts shares) and serves payouts.
#   * The lease lasts LEASE_TTL=90s and is renewed every 15s. A primary that cannot renew for FENCE_AFTER=45s
#     fences itself (stops Miningcore, payout API returns 409) BEFORE the lease can expire for anyone else.
#   * A standby only asks for the lease when its Zebra is synced and its replica is streaming.
#   * Taking the lease bumps the epoch; the payout signer must quote the epoch, so a stale primary can't pay.
set -uo pipefail
. /etc/rogue-pool/agent.env   # SITE WITNESS_URL WITNESS_TOKEN POOL_DIR
FENCE_AFTER=${FENCE_AFTER:-45}
MC_PROFILE=${MC_PROFILE:-active}   # compose profile holding the miningcore service (Orin: pool, Thor: active)
ROLE_FILE=/run/rogue-pool/role.json
mkdir -p /run/rogue-pool
cd "$POOL_DIR"
log(){ echo "$(date -Is) [$SITE] $*"; }
role(){ python3 -c 'import json,sys;print(json.load(open(sys.argv[1])).get("role","none"))' "$ROLE_FILE" 2>/dev/null || echo none; }
write_role(){ printf '{"role":"%s","epoch":%s,"site":"%s","at":"%s"}\n' "$1" "$2" "$SITE" "$(date -Is)" > "$ROLE_FILE.tmp" && mv "$ROLE_FILE.tmp" "$ROLE_FILE"; }
fence(){ docker compose --profile "$MC_PROFILE" stop miningcore >/dev/null 2>&1; rm -f /run/rogue-pool/mc_wait; write_role fenced "${1:--1}"; log "FENCED: $2"; }
zebra_synced(){
  local pw; pw=$(cat secrets/zebra_rpc_password 2>/dev/null) || return 1
  curl -s -m 5 -u "pool:$pw" -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getblockchaininfo","params":[]}' http://127.0.0.1:8232 \
   | python3 -c 'import json,sys;r=json.load(sys.stdin)["result"];sys.exit(0 if r.get("verificationprogress",0)>0.9999 else 1)' 2>/dev/null
}
mc_ready(){ [ -f miningcore/config.json ] && ! grep -q '__POOL_HOT_WALLET' miningcore/config.json; }
mc_running(){ [ "$(docker inspect -f '{{.State.Running}}' zcash-miningcore 2>/dev/null)" = true ]; }
# Miningcore only runs on the lease holder, and only once Zebra is at the tip and the pool address is set.
# Called every loop while primary, so Miningcore starts by itself when Zebra finishes syncing.
mc_ensure(){
  if zebra_synced && mc_ready; then mc_running || { docker compose --profile "$MC_PROFILE" up -d --no-deps miningcore >/dev/null 2>&1 && log "Miningcore started (Zebra at tip)"; }
  else [ -f /run/rogue-pool/mc_wait ] || { log "Miningcore waiting: zebra_synced=$(zebra_synced && echo yes || echo no) pool_address_set=$(mc_ready && echo yes || echo no)"; touch /run/rogue-pool/mc_wait; }; fi
}
pg_in_recovery(){ docker exec zcash-postgres psql -U miningcore -d miningcore -Atc 'select pg_is_in_recovery()' 2>/dev/null; }
replica_ok(){ [ "$(pg_in_recovery)" = "f" ] && return 0; docker exec zcash-postgres psql -U miningcore -d miningcore -Atc "select status from pg_stat_wal_receiver" 2>/dev/null | grep -q streaming; }
[ -f "$ROLE_FILE" ] || write_role standby 0
last_ok=$(date +%s)
while true; do
  # Healthy = may take an expired lease. A writable (authoritative) database counts even while Zebra syncs;
  # a replica site must have a synced Zebra AND a streaming replica. (The holder renews regardless.)
  healthy=false
  if [ "$(pg_in_recovery)" = "f" ]; then healthy=true; elif zebra_synced && replica_ok; then healthy=true; fi
  resp=$(curl -fsS -m 8 -H "authorization: Bearer $WITNESS_TOKEN" -H 'content-type: application/json' \
         -d "{\"site\":\"$SITE\",\"healthy\":$healthy}" "$WITNESS_URL/lease" 2>/dev/null)
  now=$(date +%s)
  if [ -n "$resp" ]; then
    last_ok=$now
    holder=$(echo "$resp" | python3 -c 'import json,sys;print(json.load(sys.stdin)["holder"] or "")')
    epoch=$(echo "$resp" | python3 -c 'import json,sys;print(json.load(sys.stdin)["epoch"])')
    if [ "$holder" = "$SITE" ]; then
      if [ "$(role)" != primary ]; then
        if [ "$(pg_in_recovery)" = "t" ]; then log "promoting Postgres replica"; docker exec zcash-postgres psql -U miningcore -d miningcore -c 'select pg_promote(true, 60)'; fi
        if [ "$(pg_in_recovery)" = "f" ]; then
          write_role primary "$epoch"; log "PRIMARY (epoch $epoch)"; rm -f /run/rogue-pool/mc_wait; mc_ensure
        else fence "$epoch" "promotion failed"; fi
      else write_role primary "$epoch"; mc_ensure; fi
    else
      if [ "$(role)" = primary ]; then fence "$epoch" "lease held by $holder"; fi
      [ "$(role)" = fenced ] || write_role standby "$epoch"
    fi
  elif [ "$(role)" = primary ] && [ $((now - last_ok)) -ge "$FENCE_AFTER" ]; then
    fence -1 "witness unreachable for $((now - last_ok))s"
  fi
  sleep 15
done
