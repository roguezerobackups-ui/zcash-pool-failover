import test from "node:test"; import assert from "node:assert/strict"; import http from "node:http"; import fs from "node:fs";
import { newDb } from "pg-mem"; import { makeApp } from "../src/server.mjs"; import { hashPassword } from "../src/auth.mjs";
const { Pool } = newDb().adapters.createPg(); const db = new Pool(); const app = makeApp(db); let base, ib, s1, s2;
const run = f => fs.readFileSync(new URL(f, import.meta.url), "utf8").split(";\n").map(s => s.replace(/^--.*$/mg, "").trim()).filter(Boolean);
const req = (m, p, d, ck, b = base) => new Promise((res, rej) => { const body = d ? new URLSearchParams(d).toString() : null; const r = http.request(b + p, { method: m, headers: { ...(body ? { "content-type": "application/x-www-form-urlencoded" } : {}), ...(ck ? { cookie: ck } : {}) } }, x => { let s = ""; x.on("data", c => s += c); x.on("end", () => res({ status: x.statusCode, headers: x.headers, body: s })); }); r.on("error", rej); if (body) r.write(body); r.end(); });
test.before(async () => {
  for (const s of run("../db/schema.sql")) await db.query(s);
  for (const s of run("../db/seed-roster-2026-12-08.sql")) await db.query(s);
  for (const s of run("../db/seed-roster-2026-12-08.sql")) await db.query(s); // idempotent
  await db.query("UPDATE portal.users SET password_hash=$1 WHERE email='d_swartz@roguetrading.io'", [hashPassword("ownerpassword1")]);
  s1 = http.createServer(app.handle).listen(0); s2 = http.createServer(app.internal).listen(0);
  base = "http://127.0.0.1:" + s1.address().port; ib = "http://127.0.0.1:" + s2.address().port;
});
test.after(() => { s1.close(); s2.close(); });
test("roster seed + claim flow + pending accounts can mine", async () => {
  const { rows: [n] } = await db.query("SELECT count(*)::int c FROM portal.mining_accounts"); assert.equal(n.c, 11);
  const { rows: [sf] } = await db.query("SELECT a.fee_bps, u.email FROM portal.mining_accounts a JOIN portal.users u ON u.id=a.user_id WHERE a.name='swartzfamily'");
  assert.equal(sf.fee_bps, 0); assert.equal(sf.email, "d_swartz@roguetrading.io");
  assert.equal((await req("GET", "/internal/stratum-auth?user=rogueinfra3", null, null, ib)).status, 200); // pending account mines
  const l = await req("POST", "/login", { email: "d_swartz@roguetrading.io", password: "ownerpassword1" }); const ck = l.headers["set-cookie"][0].split(";")[0];
  const ad = await req("GET", "/admin", null, ck); assert.match(ad.body, /rogueinfra3/); const csrf = ad.body.match(/name="csrf" value="([^"]+)"/)[1];
  const { rows: [r3] } = await db.query("SELECT id FROM portal.mining_accounts WHERE name='rogueinfra3'");
  await req("POST", "/admin/account", { csrf, id: String(r3.id), plan: "Insurance", fee_pct: "2" }, ck);
  const cl = await req("POST", "/admin/claim", { csrf, id: String(r3.id) }, ck); const t = cl.body.match(/invite=([A-Za-z0-9_-]+)/)[1];
  const g = await req("GET", "/signup?invite=" + t); assert.match(g.body, /Claim your mining account/); assert.match(g.body, /2%/);
  const s = await req("POST", "/signup", { invite: t, email: "jon@x.com", password: "longenoughpw!", address: "t1ZPRkBqgtkdizNfrJtx9vTJzeYQYWL4qy6" }); assert.equal(s.status, 303);
  const jck = s.headers["set-cookie"][0].split(";")[0];
  const v = await req("GET", "/account/rogueinfra3", null, jck); assert.equal(v.status, 200); assert.match(v.body, /860\.173/); assert.match(v.body, /troubleshooting/);
  assert.equal((await req("GET", "/account/swartzfamily", null, jck)).status, 404);
  assert.equal((await req("GET", "/signup?invite=" + t)).status, 404);
});
