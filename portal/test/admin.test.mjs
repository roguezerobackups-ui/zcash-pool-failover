import test from "node:test"; import assert from "node:assert/strict"; import http from "node:http"; import fs from "node:fs";
import { newDb } from "pg-mem"; import { makeApp } from "../src/server.mjs"; import { sha256, hashPassword } from "../src/auth.mjs"; import { createBatch, balances } from "../src/services.mjs";
const { Pool } = newDb().adapters.createPg(); const db = new Pool(); const app = makeApp(db); let base, srv;
const req = (method, path, data, cookie) => new Promise((res, rej) => { const body = data ? new URLSearchParams(data).toString() : null;
  const r = http.request(base + path, { method, headers: { ...(body ? { "content-type": "application/x-www-form-urlencoded" } : {}), ...(cookie ? { cookie } : {}) } }, x => { let s = ""; x.on("data", c => s += c); x.on("end", () => res({ status: x.statusCode, headers: x.headers, body: s })); }); r.on("error", rej); if (body) r.write(body); r.end(); });
test.before(async () => {
  for (const s of fs.readFileSync(new URL("../db/schema.sql", import.meta.url), "utf8").split(";").map(s => s.trim()).filter(Boolean)) await db.query(s);
  await db.query("INSERT INTO portal.users (email, password_hash, role, fee_bps) VALUES ('d_swartz@roguetrading.io', $1, 'owner', 0)", [hashPassword("ownerpassword1")]);
  srv = http.createServer(app.handle).listen(0); base = "http://127.0.0.1:" + srv.address().port;
});
test.after(() => srv.close());
test("owner admin: invite link with custom fee, edit fee, batch", async () => {
  const l = await req("POST", "/login", { email: "d_swartz@roguetrading.io", password: "ownerpassword1" }); const ck = l.headers["set-cookie"][0].split(";")[0];
  const ad = await req("GET", "/admin", null, ck); assert.equal(ad.status, 200); const csrf = ad.body.match(/name="csrf" value="([^"]+)"/)[1];
  const inv = await req("POST", "/admin/invite", { csrf, fee_pct: "0.75", role: "client", max_uses: "1", days: "7", note: "Acme deal" }, ck);
  const t = inv.body.match(/invite=([A-Za-z0-9_-]+)/)[1];
  const s = await req("POST", "/signup", { invite: t, email: "acme@x.com", password: "longenoughpw!", account: "acme", address: "t1ZPRkBqgtkdizNfrJtx9vTJzeYQYWL4qy6" });
  assert.equal(s.status, 303);
  const { rows: [a] } = await db.query("SELECT id, fee_bps FROM portal.mining_accounts WHERE name='acme'"); assert.equal(a.fee_bps, 75);
  const { rows: [u] } = await db.query("SELECT id FROM portal.users WHERE email='acme@x.com'");
  await req("POST", "/admin/user", { csrf, id: String(u.id), role: "managed", fee_pct: "6", apply_accounts: "on" }, ck);
  const { rows: [a2] } = await db.query("SELECT fee_bps FROM portal.mining_accounts WHERE name='acme'"); assert.equal(a2.fee_bps, 600);
  await db.query("UPDATE portal.mining_accounts SET wallet_changed_at = now() - interval '2 days'");
  await db.query("INSERT INTO portal.credits (block_hash, height, account, gross_zat, fee_zat, net_zat) VALUES ('h1', 1, 'acme', 1000000, 60000, 940000)");
  await db.query("INSERT INTO portal.fee_credits (block_hash, address, zat) VALUES ('h1','t1ZPRkBqgtkdizNfrJtx9vTJzeYQYWL4qy6',35000),('h1','t1WahpVc8AYWiWq2mcCqcxKtVRMZDR2MkNF',25000)");
  assert.equal((await createBatch(db, "midday")).skipped, "nothing to pay"); // acme is daily
  const b = await createBatch(db, "midnight", false); assert.equal(b.status, "pending");
  assert.equal((await balances(db)).find(x => x.account === "acme").zat, 0n);
  const ad2 = await req("GET", "/admin", null, ck); assert.match(ad2.body, /Approve/);
});
