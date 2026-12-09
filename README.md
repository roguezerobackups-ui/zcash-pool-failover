# Rogue Infrastructure Zcash pool - failover (standby) site installer

Installs a **hot standby** of the Rogue Zcash (Equihash 200,9) ASIC pool on a second machine (target: the
Jetson AGX Thor in Baltimore, MD). It takes over automatically if the Orin primary goes down.

**This machine never holds funds.** It knows only the public pool address. Wallet keys and payouts live only on
Dylan's Mac mini (Leanna's Mini), which pays from whichever site currently holds the primary lease.

## Supported platforms (checked by the preflight; it stops otherwise)
- NVIDIA Jetson AGX Thor (arm64 SBSA, JetPack 7 / Ubuntu 24.04), Jetson AGX Orin (Ubuntu 22.04+)
- Generic Ubuntu 22.04 / 24.04 on arm64 or amd64
- >= 16 GB RAM, >= 600 GB free at `DATA_DIR` (NVMe), reachable public TCP 3032/3033 for stratum

## What it installs
| Piece | Image | Standby behaviour |
|---|---|---|
| Zebra 7.3.0 (own mainnet sync) | `zfnd/zebra:7.3.0` (multi-arch) | syncs continuously (1-2 days first time) |
| PostgreSQL 16 | `postgres:16-bookworm` | streaming replica of Orin over Tailscale |
| Miningcore (pinned 4b628c1 + Rogue patches, image tag 4b628c1-r3: Zebra-built NU7 coinbase, z-address only required with Miningcore payouts) | prebuilt GHCR image, else built from `miningcore/Dockerfile` | **stopped** (no share counting) until promoted |
| Portal (accounts, dashboard) | prebuilt GHCR image, else built from `portal/Dockerfile` | read-only; payouts API refuses (409) |
| nginx + cloudflared (Thor's own tunnel) | official images | serves only when the witness points DNS here |
| `rogue-failover-agent` (systemd) | - | renews/obtains the lease, promotes, fences |

## Install (on the standby machine)
1. Dylan sends you, separately, the values for `.env.example` (secrets list below).
2. Save them: `sudo install -m 600 /dev/null /etc/rogue-pool/install.env` (create the dir first), paste the values.
3. One-line install:

```
sudo mkdir -p /etc/rogue-pool && git clone https://github.com/roguezerobackups-ui/zcash-pool-failover.git ~/zcash-pool-failover && cd ~/zcash-pool-failover && sudo ./install.sh /etc/rogue-pool/install.env
```

Re-running is safe. Status any time: `sudo /opt/rogue-pool/failover/status.sh`.

## Pending values (install now, finish later)
POOL_ADDRESS=PENDING and/or WITNESS_URL=PENDING are accepted. The preflight prints a WARNING instead of stopping.
- POOL_ADDRESS=PENDING: Zebra starts and syncs with miner_address unset. Miningcore and the failover agent stay disabled.
- WITNESS_URL=PENDING: the failover agent stays disabled (no automatic failover yet).
- If Orin's Postgres (5432 over Tailscale) is unreachable, the installer warns and continues; Zebra still syncs. The replica is set up on a later run.

When Dylan sends the real values, put them in the same env file and run:

    sudo ./install.sh --update-env /etc/rogue-pool/install.env

--update-env re-applies the values (Zebra miner address, Miningcore config, failover agent on/off) and skips package installs, image pulls and the base backup. A full re-run of the installer with the same env file does the same plus the skipped steps, and is safe to repeat.

## Secrets Dylan must send (never in this repo)
`TS_AUTHKEY`, `PG_REPL_PASSWORD`, `MC_PG_PASSWORD`, `WITNESS_TOKEN` (TOKEN_THOR), `PAYOUT_API_TOKEN`, `CF_TUNNEL_TOKEN`.
Non-secret: `POOL_ADDRESS` (public t1), `WITNESS_URL`.

## Before installing Thor (Dylan's side, once)
1. Orin: `sudo PG_REPL_PASSWORD=... THOR_TS_IP=... orin-primary/enable-replication.sh`.
2. Deploy the witness Worker (`witness/`, `wrangler deploy` + secrets) - see docs/DESIGN.md.
3. Create Cloudflare tunnels `rogue-pool-orin` and `rogue-pool-thor`; DNS-only A records
   `stratum.rogueinfrastructure.com` -> Orin public IP, `stratum-backup.rogueinfrastructure.com` -> Thor public IP.
4. Thor's router: forward TCP 3032 and 3033 to Thor (Orin's site likewise).

## Miners
Every ASIC gets two pools: pool 1 `stratum+tcp://stratum.rogueinfrastructure.com:3033`, pool 2
`stratum+tcp://stratum-backup.rogueinfrastructure.com:3033`, worker `<account>.<worker>` (e.g. `rogueinfra3.860.173`), password `x`.
The backup port only accepts connections while Thor is primary, so ASICs stay on the primary otherwise.

See docs/DESIGN.md for the failover/fencing design and failback procedure.
