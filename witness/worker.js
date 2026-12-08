// Rogue pool witness: a Cloudflare Worker + Durable Object holding the single primary lease.
// Deployed once by Dylan's side (not by the Thor installer). Secrets (wrangler secret put):
//   TOKEN_ORIN, TOKEN_THOR (site agents), TOKEN_PAYOUT (Leanna's Mini signer), TOKEN_ADMIN (manual switchover),
//   CF_API_TOKEN (DNS edit on the zone), ZONE_ID, RECORD_ID (mining.<domain> CNAME), TUNNEL_ORIN, TUNNEL_THOR (tunnel UUIDs).
const TTL = 90000;
export class Lease {
  constructor(state, env) { this.state = state; this.env = env; }
  async fetch(req) {
    const url = new URL(req.url); const now = Date.now();
    const s = (await this.state.storage.get("s")) || { holder: null, epoch: 0, renewedAt: 0 };
    const valid = s.holder && now - s.renewedAt < TTL;
    if (url.pathname === "/lease") {
      const { site, healthy } = await req.json();
      if (s.holder === site && valid) { s.renewedAt = now; await this.state.storage.put("s", s); }
      else if (!valid && healthy === true) {
        // Expired lease: a healthy site may take it, except (1) Orin may not silently retake from Thor after a
        // failover (its DB is stale; failback = manual /switchover after Orin re-syncs as a replica), and
        // (2) for 5 minutes after a /switchover only the chosen site may take it.
        const blocked = (site === "orin" && s.holder === "thor") || (s.preferred && s.preferred !== site && now - (s.switchAt || 0) < 300000);
        if (!blocked) {
          const changed = s.holder !== site; s.holder = site; s.renewedAt = now; if (changed) { s.epoch++; await this.pointDns(site); }
          await this.state.storage.put("s", s);
        }
      }
      const v2 = s.holder && Date.now() - s.renewedAt < TTL;
      return Response.json({ holder: v2 ? s.holder : null, epoch: s.epoch, ttlMs: TTL });
    }
    if (url.pathname === "/primary") return Response.json({ holder: valid ? s.holder : null, epoch: s.epoch, valid: !!valid, msLeft: valid ? TTL - (now - s.renewedAt) : 0 });
    if (url.pathname === "/switchover") {
      const { to } = await req.json(); if (!["orin", "thor"].includes(to)) return new Response("bad", { status: 400 });
      s.holder = null; s.renewedAt = 0; s.preferred = to; s.switchAt = now; s.epoch++; await this.state.storage.put("s", s);
      return Response.json({ ok: true, note: "lease cleared; " + to + " takes it on its next healthy renew; old primary fences itself" });
    }
    return new Response("not found", { status: 404 });
  }
  async pointDns(site) {
    const t = site === "orin" ? this.env.TUNNEL_ORIN : this.env.TUNNEL_THOR; if (!t || !this.env.CF_API_TOKEN) return;
    await fetch("https://api.cloudflare.com/client/v4/zones/" + this.env.ZONE_ID + "/dns_records/" + this.env.RECORD_ID, {
      method: "PATCH", headers: { authorization: "Bearer " + this.env.CF_API_TOKEN, "content-type": "application/json" },
      body: JSON.stringify({ type: "CNAME", content: t + ".cfargotunnel.com", proxied: true }) });
  }
}
export default {
  async fetch(req, env) {
    const url = new URL(req.url); const auth = (req.headers.get("authorization") || "").replace(/^Bearer /, "");
    const who = auth && auth === env.TOKEN_ORIN ? "orin" : auth === env.TOKEN_THOR ? "thor" : auth === env.TOKEN_PAYOUT ? "payout" : auth === env.TOKEN_ADMIN ? "admin" : null;
    if (!who) return new Response("unauthorized", { status: 401 });
    if (url.pathname === "/lease") { const b = await req.clone().json(); if (b.site !== who) return new Response("site/token mismatch", { status: 403 }); }
    else if (url.pathname === "/switchover" && who !== "admin") return new Response("forbidden", { status: 403 });
    else if (url.pathname === "/primary" && !["payout", "admin"].includes(who)) return new Response("forbidden", { status: 403 });
    const stub = env.LEASE.get(env.LEASE.idFromName("zec1"));
    return stub.fetch(req);
  }
};
