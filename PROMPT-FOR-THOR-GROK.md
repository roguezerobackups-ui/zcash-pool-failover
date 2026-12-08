Paste this to the Grok agent on the Thor machine:

---
Install the Rogue Infrastructure Zcash pool **standby (failover) site** on this machine.

1. Repo: https://github.com/roguezerobackups-ui/zcash-pool-failover (private - use the access Dylan granted).
2. Read README.md fully first. Run the preflight by itself if unsure: it prints model, arch, Ubuntu version, RAM and
   free disk and STOPS if unsupported - if it stops, report the output and do nothing else.
3. Create /etc/rogue-pool/install.env (chmod 600) from .env.example. Dylan sends the secret values separately; never
   print, log, commit, or paste them anywhere. If any value is missing, stop and ask Dylan.
4. Make sure DATA_DIR is on the NVMe with >= 600 GB free.
5. Run: sudo ./install.sh /etc/rogue-pool/install.env
6. Report back: preflight line, `sudo /opt/rogue-pool/failover/status.sh` output, Tailscale IP, whether Postgres shows
   "streaming", Zebra height, and the machine's public IP.
Rules: this machine must never hold wallet keys or send funds. Don't change router/firewall settings other than what
Dylan asks (TCP 3032/3033 forward). Don't start Miningcore manually - the failover agent does that.
---
