// End-to-end against pg-mem: invite signup with locked custom fee, login, wallet change rules, stratum auth, sub-accounts, watcher.
import test from "node:test"; import assert from "node:assert/strict"; import http from "node:http"; import fs from "node:fs";
import { newDb } from "pg-mem";
import { makeApp } from "../src/server.mjs"; import { sha256 } from "../src/auth.mjs";
const mem = newDb(); const { Pool } = mem.adapters.createPg(); const db = new Pool();
const app = makeApp(db);
let base, ibase, srv, isrv;
function req(method, path, data, cookie, b = base) {
  return new Promise((res, rej) => { const body = data ? new URLSearchParams(data).toString() : null;
    const r = http.request(b + path, { method, headers: { ...(body ? { "content-type": "application/x-www-form-urlencoded" } : {}), ...(cookie ? { cookie } : {}) } }, x => { let s = ""; x.on("data", c => s += c); x.on("end", () => res({ status: x.statusCode, headers: x.headers, body: s })); });
    r.on("error", rej); if (body) r.write(body); r.end(); });
}
test.before(async () => {
  for (const stmt of fs.readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8").split(";").map(s => s.trim()).filter(Boolean)) await db.query(stmt);
  await db.query("INSERT INTO portal.invites (token_hash, fee_bps, role, note, max_uses) VALUES ($1, 50, 'client', 'deal', 1)", [sha256("INVITE-TOKEN-1234567890")]);
  srv = http.createServer(app.handle).listen(0); isrv = http.createServer(app.internal).listen(0);
  base = "http://127.0.0.1:" + srv.address().port; ibase = "http://127.0.0.1:" + isrv.address().port;
});
test.after(() => { srv.close(); isrv.close(); });
test("flow", async () => {
  assert.equal((await req("GET", "/dashboard")).status, 303);
  assert.equal((await req("GET", "/signup?invite=bad")).status, 404);
  const g = await req("GET", "/signup?invite=INVITE-TOKEN-1234567890"); assert.match(g.body, /0\.5%/);
  const bad = await req("POST", "/signup", { invite: "INVITE-TOKEN-1234567890", email: "c@x.com", password: "longenoughpw!", account: "acme", address: "zs1nope" });
  assert.equal(bad.status, 400);
  const s = await req("POST", "/signup", { invite: "INVITE-TOKEN-1234567890", email: "c@x.com", password: "longenoughpw!", account: "acme", address: "t1ZPRkBqgtkdizNfrJtx9vTJzeYQYWL4qy6" });
  assert.equal(s.status, 303); const ck = s.headers["set-cookie"][0].split(";")[0];
  const { rows: [a] } = await db.query("SELECT fee_bps FROM portal.mining_accounts WHERE name='acme'"); assert.equal(a.fee_bps, 50);
  assert.equal((await req("GET", "/signup?invite=INVITE-TOKEN-1234567890")).status, 404); // single use
  const dash = await req("GET", "/dashboard", null, ck); assert.match(dash.body, /acme/);
  const csrf = dash.body.match(/name="csrf" value="([^"]+)"/)[1];
  assert.equal((await req("POST", "/accounts", { name: "acme2" }, ck)).status, 403); // no csrf
  assert.equal((await req("POST", "/accounts", { name: "acme2", csrf }, ck)).status, 303);
  const wrongpw = await req("POST", "/account/acme/wallet", { csrf, address: "t1WahpVc8AYWiWq2mcCqcxKtVRMZDR2MkNF", password: "nope" }, ck); assert.match(wrongpw.headers.location, /Wrong/);
  const ok = await req("POST", "/account/acme/wallet", { csrf, address: "t1WahpVc8AYWiWq2mcCqcxKtVRMZDR2MkNF", password: "longenoughpw!" }, ck); assert.match(ok.headers.location, /ok=1/);
  const fr = await req("POST", "/account/acme/frequency", { csrf, frequency: "twice" }, ck); assert.equal(fr.status, 303);
  const { rows: [b] } = await db.query("SELECT payout_address, payout_frequency FROM portal.mining_accounts WHERE name='acme'");
  assert.equal(b.payout_address, "t1WahpVc8AYWiWq2mcCqcxKtVRMZDR2MkNF"); assert.equal(b.payout_frequency, "twice");
  assert.equal((await req("GET", "/internal/stratum-auth?user=acme", null, null, ibase)).status, 200);
  assert.equal((await req("GET", "/internal/stratum-auth?user=ghost", null, null, ibase)).status, 403);
  const w = await req("POST", "/account/acme/watchers", { csrf, label: "investor" }, ck); const wl = w.body.match(/\/watch\/([A-Za-z0-9_-]+)/)[1];
  const wv = await req("GET", "/watch/" + wl); assert.equal(wv.status, 200); assert.match(wv.body, /watcher view/); assert.doesNotMatch(wv.body, /Change wallet/);
  assert.equal((await req("GET", "/admin", null, ck)).status, 403);
  const other = await req("GET", "/account/nobody", null, ck); assert.equal(other.status, 404);
  const login = await req("POST", "/login", { email: "c@x.com", password: "longenoughpw!" }); assert.equal(login.status, 303);
  const home = await req("GET", "/"); assert.equal(home.status, 200); assert.match(home.body, /offline or syncing/);
});
