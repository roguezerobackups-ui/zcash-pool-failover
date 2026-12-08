# Failover design

## Roles
- **Witness** (Cloudflare Worker + Durable Object, outside both sites): holds one lease {holder, epoch}. TTL 90 s.
- **Site agent** (Orin and Thor, every 15 s): renews (primary) or requests (standby, only when Zebra synced AND
  replica streaming) the lease. Holder change bumps the epoch and repoints `mining.<domain>` to the holder's tunnel.
- **Payout signer** (Leanna's Mini, 00:00/12:00 ET): asks the witness `/primary` for {holder, epoch}, calls only
  that site's payout API with header `X-Lease-Epoch`. A site answers only if its role file says primary for
  that exact epoch. Mac offline -> batches wait for the next run.

## Fencing (never two primaries)
- Primary that cannot renew for 45 s fences itself: stops Miningcore (no share counting, stratum closed) and its
  payout API returns 409. 45 s < 90 s TTL, so the old primary is fenced before anyone else can get the lease.
- Only the lease holder runs Miningcore, so shares are never counted twice. Postgres has one writer: Thor's
  replica is promoted only while Thor holds the lease.
- After a failover, Orin may NOT retake the lease automatically (its DB is behind). Failback is manual:
  re-seed Orin as a replica of Thor (pg_basebackup), wait for catch-up, then `POST /switchover {"to":"orin"}`
  with the admin token. For 5 min after a switchover only the chosen site may take the lease.
- Witness unreachable from both sites: the primary fences after 45 s and nobody takes over (safe, pool pauses);
  ASICs keep retrying.

## Hostnames
- `mining.rogueinfrastructure.com` - website, proxied CNAME to the holder's Cloudflare tunnel (witness edits it).
- `stratum.rogueinfrastructure.com` - DNS-only A, Orin site public IP (TCP 3032/3033).
- `stratum-backup.rogueinfrastructure.com` - DNS-only A, Thor site public IP.
Stratum is raw TCP: it cannot ride the free Cloudflare proxy/tunnel, so it needs router port forwards.

## Data loss window
Streaming replication is asynchronous: up to a few seconds of shares may be lost on an unplanned failover.
Balances/credits are only written at block maturity, so payouts stay consistent.
