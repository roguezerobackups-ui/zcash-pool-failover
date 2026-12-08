#!/bin/bash
# Run ONCE on the Orin PRIMARY (by Dylan's agent, not the Thor installer) before installing Thor.
#   sudo PG_REPL_PASSWORD=... THOR_TS_IP=100.x.y.z ./enable-replication.sh
# Creates the 'replicator' role, lets ONLY Thor's Tailscale IP replicate, and makes Postgres also listen on
# Orin's Tailscale IP. Restarts only the zcash-postgres container (pool DB), nothing else.
set -euo pipefail
: "${PG_REPL_PASSWORD:?}" "${THOR_TS_IP:?}"
ORIN_TS_IP=${ORIN_TS_IP:-100.105.207.120}; POOL=/mnt/nvme/zcash-pool
docker exec -i zcash-postgres psql -v ON_ERROR_STOP=1 -U miningcore -d miningcore -v pw="$PG_REPL_PASSWORD" <<'SQL'
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='replicator') THEN CREATE ROLE replicator WITH REPLICATION LOGIN; END IF; END $$;
ALTER ROLE replicator WITH PASSWORD :'pw';
ALTER SYSTEM SET wal_level = 'replica';
ALTER SYSTEM SET max_wal_senders = 5;
ALTER SYSTEM SET max_replication_slots = 5;
ALTER SYSTEM SET wal_keep_size = '2GB';
SQL
HBA=$POOL/data/postgres/pg_hba.conf
grep -q "replicator $THOR_TS_IP/32" "$HBA" || echo "host replication replicator $THOR_TS_IP/32 scram-sha-256" >> "$HBA"
sed -i "s|listen_addresses=127.0.0.1|listen_addresses=127.0.0.1,$ORIN_TS_IP|" $POOL/compose.yml
cd $POOL && docker compose up -d postgres && sleep 5
docker exec zcash-postgres psql -U miningcore -d miningcore -Atc "show wal_level; show listen_addresses"
echo "Orin ready for Thor replica."
