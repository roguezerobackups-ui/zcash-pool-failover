#!/bin/bash
# Rogue Zcash pool - STANDBY (failover) site installer. Idempotent; safe to re-run.
# Usage:  sudo ./install.sh [--update-env] [/path/to/rogue-pool.env]
#   --update-env : only re-apply values from the env file (Zebra miner address, Miningcore config,
#                  failover agent on/off). Skips package installs, image pulls and the base backup.
#   Re-running the full install with the same env file is also safe and applies new values.
#   POOL_ADDRESS=PENDING / WITNESS_URL=PENDING are accepted: Zebra syncs, Miningcore + failover agent stay off.
# The env file holds the secrets Dylan sends separately (see .env.example). Nothing secret lives in this repo.
# This machine NEVER holds wallet keys: it knows only the public pool address. Payouts run on Dylan's Mac.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
UPDATE_ONLY=0; ENV_FILE=""
for a in "$@"; do case "$a" in --update-env) UPDATE_ONLY=1;; *) ENV_FILE="$a";; esac; done
ENV_FILE=${ENV_FILE:-/etc/rogue-pool/install.env}
log(){ echo -e "\033[1;33m[rogue-pool]\033[0m $*"; }
die(){ echo -e "\033[1;31m[rogue-pool] STOP:\033[0m $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "run with sudo"
[ -f "$ENV_FILE" ] || die "env file $ENV_FILE not found (copy .env.example, fill it in, chmod 600)"
set -a; . "$ENV_FILE"; set +a
: "${DATA_DIR:=/srv/rogue-pool}" "${SITE:=thor}" "${ORIN_TS_IP:=100.105.207.120}" "${INSTALL_DIR:=/opt/rogue-pool}"
: "${MININGCORE_IMAGE:=ghcr.io/roguezerobackups-ui/rogue-miningcore:4b628c1-r3}" "${PORTAL_IMAGE:=ghcr.io/roguezerobackups-ui/rogue-pool-portal:0.1.0}"
export DATA_DIR MININGCORE_IMAGE PORTAL_IMAGE

# ---------- 1. Preflight: print hardware/OS, stop if unsupported ----------
ARCH=$(uname -m); . /etc/os-release
MODEL=$(tr -d '\0' < /proc/device-tree/model 2>/dev/null || cat /sys/class/dmi/id/product_name 2>/dev/null || echo unknown)
L4T=$(head -1 /etc/nv_tegra_release 2>/dev/null || true)
JP=$(dpkg-query -W -f='${Version}' nvidia-jetpack 2>/dev/null || true)
RAM_GB=$(awk '/MemTotal/ {printf "%d", $2/1048576}' /proc/meminfo)
mkdir -p "$DATA_DIR"; FREE_GB=$(df -BG --output=avail "$DATA_DIR" | tail -1 | tr -dc 0-9)
log "Preflight: model='$MODEL' arch=$ARCH os=$PRETTY_NAME kernel=$(uname -r) ram=${RAM_GB}GB free(${DATA_DIR})=${FREE_GB}GB"
[ -n "$L4T" ] && log "Jetson L4T: $L4T  JetPack: ${JP:-unknown}"
case "$ARCH" in aarch64|x86_64) ;; *) die "unsupported CPU arch $ARCH (need arm64 or amd64)";; esac
[ "$ID" = ubuntu ] || die "unsupported OS $ID (need Ubuntu 22.04 or 24.04)"
case "$VERSION_ID" in 22.04|24.04) ;; *) die "unsupported Ubuntu $VERSION_ID (need 22.04 or 24.04)";; esac
case "$MODEL" in *Thor*) PLATFORM=jetson-thor;; *Orin*) PLATFORM=jetson-orin;; *Jetson*) PLATFORM=jetson-other;; *) PLATFORM=generic-$ARCH;; esac
[ "$PLATFORM" = jetson-other ] && die "older Jetson ($MODEL) not supported"
[ "$RAM_GB" -ge 15 ] || die "need >= 16 GB RAM (have ${RAM_GB})"
[ "$FREE_GB" -ge 600 ] || die "need >= 600 GB free at DATA_DIR=$DATA_DIR (have ${FREE_GB}GB). Point DATA_DIR at the NVMe."
warn(){ echo -e "\033[1;35m[rogue-pool] WARNING:\033[0m $*"; }
for v in TS_AUTHKEY PG_REPL_PASSWORD MC_PG_PASSWORD WITNESS_TOKEN PAYOUT_API_TOKEN CF_TUNNEL_TOKEN; do
  [ -n "${!v:-}" ] || die "missing $v in $ENV_FILE"; done
: "${POOL_ADDRESS:=PENDING}" "${WITNESS_URL:=PENDING}"
POOL_PENDING=0; WITNESS_PENDING=0
if [ "${POOL_ADDRESS^^}" = PENDING ]; then POOL_PENDING=1; warn "POOL_ADDRESS=PENDING: Zebra will sync with miner_address unset; Miningcore and the failover agent stay disabled."
elif ! [[ "$POOL_ADDRESS" =~ ^t1[1-9A-HJ-NP-Za-km-z]{33}$ ]]; then die "POOL_ADDRESS must be the public t1 pool address or PENDING"; fi
if [ "${WITNESS_URL^^}" = PENDING ]; then WITNESS_PENDING=1; warn "WITNESS_URL=PENDING: failover agent stays disabled (no automatic failover yet)."
elif ! [[ "$WITNESS_URL" =~ ^https:// ]]; then die "WITNESS_URL must start with https:// or be PENDING"; fi
log "Platform: $PLATFORM - OK"

if [ "$UPDATE_ONLY" = 0 ]; then
# ---------- 2. Packages, Docker, Tailscale ----------
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq && apt-get install -y -qq ca-certificates curl gnupg python3 rsync jq >/dev/null
if ! command -v docker >/dev/null; then
  log "Installing Docker CE (official repo)"
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $VERSION_CODENAME stable" > /etc/apt/sources.list.d/docker.list
  apt-get update -qq && apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin >/dev/null
else log "Docker present: $(docker --version) (kept as is; JetPack's NVIDIA runtime untouched)"; fi
docker compose version >/dev/null 2>&1 || apt-get install -y -qq docker-compose-plugin >/dev/null || die "docker compose plugin missing"
systemctl enable --now docker >/dev/null
if ! command -v tailscale >/dev/null; then log "Installing Tailscale"; curl -fsSL https://tailscale.com/install.sh | sh >/dev/null; fi
systemctl enable --now tailscaled >/dev/null
tailscale status >/dev/null 2>&1 || tailscale up --authkey="$TS_AUTHKEY" --hostname="rogue-pool-$SITE" --accept-routes=false
for i in $(seq 1 20); do timeout 3 bash -c "</dev/tcp/$ORIN_TS_IP/5432" 2>/dev/null && break; sleep 3; done
ORIN_PG_OK=1
timeout 3 bash -c "</dev/tcp/$ORIN_TS_IP/5432" 2>/dev/null || { ORIN_PG_OK=0; warn "cannot reach Orin Postgres at $ORIN_TS_IP:5432 over Tailscale - continuing; Zebra still syncs. Re-run later to set up the replica."; }
log "Tailscale up: $(tailscale ip -4 | head -1)"

else
  ORIN_PG_OK=0; timeout 3 bash -c "</dev/tcp/$ORIN_TS_IP/5432" 2>/dev/null && ORIN_PG_OK=1
  log "--update-env: re-applying values from $ENV_FILE"
fi

# ---------- 3. Files + secrets (0600/0400, never printed) ----------
mkdir -p "$INSTALL_DIR" "$DATA_DIR"/zebra "$DATA_DIR"/postgres "$DATA_DIR"/miningcore /etc/rogue-pool /run/rogue-pool
# Same-dir safe: if the checkout IS the install dir (or a symlink to it), skip the copy.
same_dir(){ [ "$(realpath "$1" 2>/dev/null)" = "$(realpath "$2" 2>/dev/null)" ]; }
if same_dir "$HERE" "$INSTALL_DIR"; then log "checkout is the install dir ($INSTALL_DIR) - no file copy needed"; else
  rsync -a --delete --exclude .git --exclude secrets "$HERE"/ "$INSTALL_DIR"/
fi
cd "$INSTALL_DIR"; mkdir -p secrets; chmod 700 secrets; umask 077
[ -s secrets/zebra_rpc_password ] || tr -dc A-Za-z0-9 </dev/urandom | head -c 40 > secrets/zebra_rpc_password
printf 'DATABASE_URL=postgres://miningcore:%s@127.0.0.1:5432/miningcore\nZEBRA_RPC_URL=http://127.0.0.1:8232\nZEBRA_RPC_USER=pool\nZEBRA_RPC_PASSWORD=%s\nMININGCORE_API=http://127.0.0.1:4000\nPOOL_ID=zec1\nPUBLIC_HOST=%s\nCOOKIE_SECURE=1\nPAYOUT_LISTEN=%s:8092\nPAYOUT_API_TOKEN=%s\nPOOL_HOT_WALLET=%s\nROLE_FILE=/run/rogue-pool/role.json\n' \
  "$MC_PG_PASSWORD" "$(cat secrets/zebra_rpc_password)" "${PUBLIC_HOST:-mining.rogueinfrastructure.com}" "$(tailscale ip -4 | head -1)" "$PAYOUT_API_TOKEN" "$POOL_ADDRESS" > secrets/portal.env
printf 'SITE=%s\nWITNESS_URL=%s\nWITNESS_TOKEN=%s\nPOOL_DIR=%s\n' "$SITE" "$WITNESS_URL" "$WITNESS_TOKEN" "$INSTALL_DIR" > /etc/rogue-pool/agent.env
printf 'DATA_DIR=%s\nMININGCORE_IMAGE=%s\nPORTAL_IMAGE=%s\nCF_TUNNEL_TOKEN=%s\n' "$DATA_DIR" "$MININGCORE_IMAGE" "$PORTAL_IMAGE" "$CF_TUNNEL_TOKEN" > .env
umask 022
if [ "$POOL_PENDING" = 1 ]; then
  sed -i -E '/^[[:space:]]*#?[[:space:]]*miner_address/d' zebra/zebrad.toml
  printf '%s\n' '# miner_address unset until Dylan provides the public pool address (re-run: sudo ./install.sh --update-env)' >> zebra/zebrad.toml
else
  sed -i -E '/^[[:space:]]*#?[[:space:]]*miner_address/d' zebra/zebrad.toml
  printf 'miner_address = "%s"\n' "$POOL_ADDRESS" >> zebra/zebrad.toml
fi
grep -q '__POOL_ADDRESS__' zebra/zebrad.toml && die "zebra config still has placeholder"
python3 - "$INSTALL_DIR" "$MC_PG_PASSWORD" <<'PY'
import sys, pathlib
d = pathlib.Path(sys.argv[1]); t = (d/"miningcore/config.template.json").read_text()
t = t.replace("__PG_PASSWORD__", sys.argv[2]).replace("__ZEBRA_RPC_PASSWORD__", (d/"secrets/zebra_rpc_password").read_text().strip())
import os; t = t.replace("__POOL_HOT_WALLET_T1__", os.environ["POOL_ADDRESS"])
o = d/"miningcore/config.json"; o.write_text(t); o.chmod(0o600)
PY
chown 10001:10001 "$DATA_DIR"/zebra secrets/zebra_rpc_password; chmod 400 secrets/zebra_rpc_password
chmod 600 secrets/portal.env .env /etc/rogue-pool/agent.env "$ENV_FILE"; chmod 711 secrets

if [ "$UPDATE_ONLY" = 0 ]; then
# ---------- 4. Images: prefer prebuilt multi-arch, build from the pinned Dockerfiles only if pull fails ----------
docker compose pull zebra postgres web cloudflared
docker pull "$PORTAL_IMAGE" || { log "portal image not published - building locally"; docker compose build portal; }
docker pull "$MININGCORE_IMAGE" || { log "miningcore image not published - building locally (~20-40 min)"; docker compose --profile active build miningcore; }

# ---------- 5. Postgres streaming replica of Orin (hot standby) ----------
if [ ! -s "$DATA_DIR"/postgres/PG_VERSION ]; then
  log "Base backup from Orin over Tailscale (replication slot rogue_$SITE)"
  chown 999:999 "$DATA_DIR"/postgres; chmod 700 "$DATA_DIR"/postgres
  if [ "$ORIN_PG_OK" = 1 ]; then
    docker run --rm --network host --user 999:999 -e PGPASSWORD="$PG_REPL_PASSWORD" -v "$DATA_DIR"/postgres:/var/lib/postgresql/data postgres:16-bookworm \
      pg_basebackup -h "$ORIN_TS_IP" -p 5432 -U replicator -D /var/lib/postgresql/data -X stream -R -C -S "rogue_$SITE" -P || { warn "base backup failed; replica not set up"; rm -rf "$DATA_DIR"/postgres/*; }
  else warn "skipping Postgres replica (Orin unreachable)"; fi
fi
fi
if [ "$UPDATE_ONLY" = 1 ]; then docker compose up -d --force-recreate zebra; else docker compose up -d zebra; fi
[ -s "$DATA_DIR"/postgres/PG_VERSION ] && docker compose up -d postgres
sleep 10
if [ -s "$DATA_DIR"/postgres/PG_VERSION ]; then
  docker exec zcash-postgres psql -U miningcore -d miningcore -Atc 'select pg_is_in_recovery()' | grep -q t && log "Postgres: streaming replica OK" || warn "Postgres is not in recovery (check before enabling failover)"
else warn "Postgres replica not set up yet"; fi

# ---------- 6. Portal (standby, read-only), web, tunnel, failover agent ----------
[ -f /run/rogue-pool/role.json ] || echo '{"role":"standby","epoch":0}' > /run/rogue-pool/role.json
docker compose up -d portal web cloudflared
same_dir failover/rogue-failover-agent.sh "$INSTALL_DIR"/failover/rogue-failover-agent.sh || install -m 755 failover/rogue-failover-agent.sh "$INSTALL_DIR"/failover/rogue-failover-agent.sh
chmod 755 "$INSTALL_DIR"/failover/rogue-failover-agent.sh
install -m 644 failover/rogue-failover-agent.service /etc/systemd/system/rogue-failover-agent.service
systemctl daemon-reload
if [ "$POOL_PENDING" = 1 ] || [ "$WITNESS_PENDING" = 1 ]; then
  systemctl disable --now rogue-failover-agent >/dev/null 2>&1 || true
  docker compose --profile active stop miningcore >/dev/null 2>&1 || true
  echo '{"role":"standby","epoch":0}' > /run/rogue-pool/role.json
  warn "Failover agent and Miningcore DISABLED (POOL_ADDRESS pending: $POOL_PENDING, WITNESS_URL pending: $WITNESS_PENDING)."
else
  systemctl enable --now rogue-failover-agent
  log "Failover agent enabled. Standby until the witness hands this site the lease."
fi
log "Zebra is starting/syncing. Status: sudo $INSTALL_DIR/failover/status.sh"
