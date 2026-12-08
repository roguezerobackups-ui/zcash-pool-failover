// Rogue Infrastructure mining pool portal (F2Pool-style). Listeners:
//   PUBLIC  0.0.0.0:8090 (behind nginx :8088) - site
//   INTERNAL 127.0.0.1:8091 - stratum username auth for Miningcore
//   PAYOUT  PAYOUT_LISTEN (Orin LAN/Tailscale IP):8092 - bearer-token API for the payout signer on Leanna's Mini
import http from "node:http";
import pg from "pg";
import { timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import { sha256, token, hashPassword, verifyPassword, passwordProblem, ACCOUNT_RE, EMAIL_RE, limited } from "./auth.mjs";
import { validateTAddress } from "./taddr.mjs";
import { defaultFeeBps, OWNER_EMAIL, FEE_WALLETS, MAX_FEE_BPS } from "./fees.mjs";
import { mc, zebra, POOL_ID, sampleOnce, processBlocks, balances, feeBalances, createBatch, zatToZec } from "./services.mjs";
const env = process.env;
// Failover role, written by the failover agent: {"role":"primary"|"standby"|"fenced","epoch":N}. No file = single-site primary.
export function currentRole() {
  if (!env.ROLE_FILE) return { role: "primary", epoch: 0 };
  try { return JSON.parse(fs.readFileSync(env.ROLE_FILE, "utf8")); } catch { return { role: "fenced", epoch: -1 }; }
}
export function makeApp(db) {
const HOST = env.PUBLIC_HOST || "mining.rogueinfrastructure.com";
const SECURE = env.COOKIE_SECURE === "1";
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtH = h => { h = Number(h) || 0; const u = ["Sol/s", "kSol/s", "MSol/s", "GSol/s"]; let i = 0; while (h >= 1000 && i < 3) { h /= 1000; i++; } return h.toFixed(2) + " " + u[i]; };
const pct = bps => (bps / 100).toFixed(2).replace(/\.?0+$/, "") + "%";
const CSS = "body{font-family:system-ui,sans-serif;margin:0;background:#0d1117;color:#e6edf3}a{color:#58a6ff}header{display:flex;gap:18px;align-items:center;padding:12px 24px;background:#161b22;border-bottom:1px solid #30363d}header b{color:#f0883e}main{max-width:1100px;margin:auto;padding:20px}.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px}.card{background:#161b22;border:1px solid #30363d;border-radius:8px;padding:14px}.card .v{font-size:22px;font-weight:600}table{width:100%;border-collapse:collapse;margin:10px 0}td,th{border-bottom:1px solid #30363d;padding:6px;text-align:left;font-size:14px}.on{color:#3fb950}.off{color:#f85149}input,select,button{background:#0d1117;color:#e6edf3;border:1px solid #30363d;border-radius:6px;padding:7px;margin:3px}button{background:#238636;cursor:pointer}.err{color:#f85149}.ok{color:#3fb950}code{background:#161b22;padding:2px 5px;border-radius:4px}";
function page(title, body, user) {
  const nav = '<header><b>ROGUE POOL</b><a href="/">Pool</a><a href="/start">Getting started</a>' + (user ? '<a href="/dashboard">My accounts</a>' + (["owner", "admin"].includes(user.role) ? '<a href="/admin">Admin</a>' : "") + '<form method="post" action="/logout" style="margin-left:auto"><input type="hidden" name="csrf" value="' + esc(user.csrf) + '"><button>Log out</button></form>' : '<a href="/login" style="margin-left:auto">Log in</a>') + "</header>";
  return '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + esc(title) + " - Rogue Pool</title><style>" + CSS + "</style></head><body>" + nav + "<main>" + body + "</main></body></html>";
}
function chart(points, w = 900, h = 160) {
  if (!points.length) return '<div class="card">No hashrate data yet</div>';
  const max = Math.max(...points.map(p => p.v), 1), t0 = points[0].t, t1 = points[points.length - 1].t || t0 + 1;
  const xy = points.map(p => (((p.t - t0) / Math.max(1, t1 - t0)) * w).toFixed(1) + "," + (h - (p.v / max) * (h - 10)).toFixed(1)).join(" ");
  return '<svg viewBox="0 0 ' + w + " " + h + '" style="width:100%;background:#161b22;border-radius:8px"><polyline fill="none" stroke="#f0883e" stroke-width="2" points="' + xy + '"/><text x="6" y="14" fill="#8b949e" font-size="12">max ' + fmtH(max) + "</text></svg>";
}
const send = (res, code, body, headers = {}) => { res.writeHead(code, { "content-type": "text/html; charset=utf-8", "x-frame-options": "DENY", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'self'; style-src 'unsafe-inline'; img-src 'self' data:", ...headers }); res.end(body); };
const json = (res, code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj, (k, v) => typeof v === "bigint" ? v.toString() : v)); };
const redirect = (res, to, headers = {}) => { res.writeHead(303, { location: to, ...headers }); res.end(); };
async function body(req) { let s = ""; for await (const c of req) { s += c; if (s.length > 65536) throw new Error("too big"); } return s; }
const form = s => Object.fromEntries(new URLSearchParams(s));
const ip = req => (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
const cookie = (req, n) => { const m = (req.headers.cookie || "").split(/;\s*/).find(c => c.startsWith(n + "=")); return m ? decodeURIComponent(m.slice(n.length + 1)) : null; };
const audit = (uid, action, detail, req) => db.query("INSERT INTO portal.audit_log (user_id, action, detail, ip) VALUES ($1,$2,$3,$4)", [uid, action, JSON.stringify(detail || {}), req ? ip(req) : null]);
async function currentUser(req) {
  const t = cookie(req, "sid"); if (!t) return null;
  const { rows: [s] } = await db.query("SELECT s.csrf, u.* FROM portal.sessions s JOIN portal.users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at > now() AND u.active", [sha256(t)]);
  return s || null;
}
async function newSession(userId) {
  const t = token(), csrf = token(16);
  await db.query("INSERT INTO portal.sessions (token_hash, user_id, csrf, expires_at) VALUES ($1,$2,$3, now() + interval '7 days')", [sha256(t), userId, csrf]);
  return "sid=" + t + "; HttpOnly; Path=/; SameSite=Lax; Max-Age=604800" + (SECURE ? "; Secure" : "");
}
const isAdmin = u => u && (u.role === "owner" || u.role === "admin");
async function ownedAccount(u, name) {
  const { rows: [a] } = await db.query("SELECT * FROM portal.mining_accounts WHERE name=$1", [name]);
  if (!a) return null; if (a.user_id !== u.id && !isAdmin(u)) return null; return a;
}
async function poolStats() { try { const p = await mc("/api/pools/" + POOL_ID); return p.pool || p; } catch { return null; } }

async function accountView(a, opts) {
  const { rows: samples } = await db.query("SELECT hashrate, sampled_at FROM portal.hashrate_samples WHERE account=$1 AND worker='' AND sampled_at > now() - interval '24 hours' ORDER BY sampled_at", [a.name]);
  const pts = samples.map(s => ({ t: new Date(s.sampled_at).getTime(), v: Number(s.hashrate) }));
  const avg = mins => { const c = Date.now() - mins * 60000; const xs = pts.filter(p => p.t >= c); return xs.length ? xs.reduce((s, p) => s + p.v, 0) / xs.length : 0; };
  const { rows: workers } = await db.query("SELECT w.*, un.model, un.label FROM portal.worker_status w LEFT JOIN portal.units un ON un.worker=w.worker AND un.account_id=$2 WHERE w.account=$1 ORDER BY w.online DESC, w.worker", [a.name, a.id]);
  const { rows: unitRows } = await db.query("SELECT worker, model, label, site, serial FROM portal.units WHERE account_id=$1", [a.id]);
  for (const un of unitRows) { const w = workers.find(x => x.worker === un.worker); if (w) { w.model = un.model; w.label = [un.label, un.site].filter(Boolean).join(" "); } else workers.push({ worker: un.worker, model: un.model, label: [un.label, un.site].filter(Boolean).join(" "), online: false, hashrate: 0, last_share_at: null }); }
  const { rows: crs } = await db.query("SELECT created_at, gross_zat, fee_zat, net_zat FROM portal.credits WHERE account=$1 AND created_at > now() - interval '60 days'", [a.name]);
  const dayET = d => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(d));
  const dm = new Map(); for (const c of crs) { const k = dayET(c.created_at); const e = dm.get(k) || { d: k, g: 0n, f: 0n, n: 0n }; e.g += BigInt(c.gross_zat); e.f += BigInt(c.fee_zat); e.n += BigInt(c.net_zat); dm.set(k, e); }
  const daily = [...dm.values()].sort((x, y) => (x.d < y.d ? 1 : -1));
  const { rows: pays } = await db.query("SELECT created_at, address, zat, txid, status FROM portal.payouts WHERE account=$1 ORDER BY created_at DESC LIMIT 100", [a.name]);
  const bal = (await balances(db)).find(b => b.account === a.name);
  const online = workers.filter(w => w.online).length;
  let h = "<h2>" + esc(a.name) + (opts.watch ? " <small>(watcher view)</small>" : "") + '</h2><div class="cards">' +
    '<div class="card">10-min hashrate<div class="v">' + fmtH(avg(10)) + '</div></div><div class="card">1-hour<div class="v">' + fmtH(avg(60)) + '</div></div><div class="card">24-hour<div class="v">' + fmtH(avg(1440)) + "</div></div>" +
    '<div class="card">Workers<div class="v"><span class="on">' + online + '</span> / <span class="off">' + (workers.length - online) + '</span></div></div><div class="card">Unpaid balance<div class="v">' + zatToZec(bal ? bal.zat : 0n) + ' ZEC</div></div><div class="card">Fee<div class="v">' + pct(a.fee_bps) + "</div></div></div><h3>Hashrate (24 h)</h3>" + chart(pts) +
    "<h3>Workers</h3><table><tr><th>Worker</th><th>Unit</th><th>Status</th><th>Hashrate</th><th>Last share (ET)</th></tr>" +
    workers.map(w => "<tr><td>" + esc(w.worker) + "</td><td>" + esc([w.model, w.label].filter(Boolean).join(" ")) + '</td><td class="' + (w.online ? "on" : "off") + '">' + (w.online ? "online" : "offline") + "</td><td>" + fmtH(w.hashrate) + "</td><td>" + (w.last_share_at ? new Date(w.last_share_at).toLocaleString("en-US", { timeZone: "America/New_York" }) : "-") + "</td></tr>").join("") + "</table>" +
    "<h3>Daily earnings</h3><table><tr><th>Day (ET)</th><th>Gross</th><th>Fee</th><th>Net ZEC</th></tr>" + daily.map(d => "<tr><td>" + d.d + "</td><td>" + zatToZec(d.g) + "</td><td>" + zatToZec(d.f) + "</td><td>" + zatToZec(d.n) + "</td></tr>").join("") + "</table>" +
    "<h3>Payouts</h3><table><tr><th>Time (ET)</th><th>Address</th><th>ZEC</th><th>Status</th><th>Tx</th></tr>" + pays.map(p => "<tr><td>" + new Date(p.created_at).toLocaleString("en-US", { timeZone: "America/New_York" }) + "</td><td>" + esc(p.address) + "</td><td>" + zatToZec(p.zat) + "</td><td>" + esc(p.status) + "</td><td>" + (p.txid ? '<a href="https://mainnet.zcashexplorer.app/transactions/' + esc(p.txid) + '">' + esc(p.txid.slice(0, 12)) + "</a>" : "") + "</td></tr>").join("") + "</table>";
  if (!opts.watch) {
    const { rows: ws } = await db.query("SELECT id, label, created_at FROM portal.watchers WHERE account_id=$1 AND NOT revoked", [a.id]);
    const c = '<input type="hidden" name="csrf" value="' + esc(opts.user.csrf) + '">';
    h += "<h3>Settings</h3>" + (opts.msg ? '<p class="' + (opts.ok ? "ok" : "err") + '">' + esc(opts.msg) + "</p>" : "") +
      '<form method="post" action="/account/' + esc(a.name) + '/wallet" class="card">' + c + "Payout wallet (transparent t1/t3 only): <b>" + esc(a.payout_address || "not set") + '</b><br><input name="address" size="40" placeholder="t1..." required> <input type="password" name="password" placeholder="Current password" required> <button>Change wallet</button><br><small>Payouts to a new wallet are held for 24 hours after a change.</small></form>' +
      '<form method="post" action="/account/' + esc(a.name) + '/frequency" class="card">' + c + 'Payout schedule: <select name="frequency"><option value="daily"' + (a.payout_frequency === "daily" ? " selected" : "") + '>Once a day (00:00 ET)</option><option value="twice"' + (a.payout_frequency === "twice" ? " selected" : "") + '>Twice a day (00:00 and 12:00 ET)</option></select><button>Save</button><br><small>No minimum. Balances smaller than the network fee roll over to the next run.</small></form>' +
      '<div class="card">Watcher links (read-only): ' + ws.map(w => esc(w.label || "link") + ' <form method="post" style="display:inline" action="/account/' + esc(a.name) + '/watchers/revoke">' + c + '<input type="hidden" name="id" value="' + w.id + '"><button>Revoke</button></form>').join(" ") +
      '<form method="post" action="/account/' + esc(a.name) + '/watchers">' + c + '<input name="label" placeholder="Label"><button>Create watcher link</button></form></div>';
  }
  return h;
}

async function handle(req, res) {
  const url = new URL(req.url, "http://x"); const path = url.pathname; const M = req.method;
  const u = await currentUser(req);
  let f = {};
  if (M === "POST") {
    f = form(await body(req));
    const pre = ["/login", "/signup", "/set-password"].includes(path);
    if (!pre && (!u || !f.csrf || f.csrf !== u.csrf)) return send(res, 403, page("Forbidden", "<p>Session expired. <a href=/login>Log in</a></p>"));
  }
  if (path === "/" && M === "GET") {
    const p = await poolStats();
    const ps = p ? p.poolStats || {} : {}, ns = p ? p.networkStats || {} : {};
    return send(res, 200, page("Pool", "<h2>Zcash (ZEC) - Equihash 200,9 - PPLNS</h2>" + (p ? "" : '<p class="err">Pool backend offline or syncing.</p>') + '<div class="cards"><div class="card">Pool hashrate<div class="v">' + fmtH(ps.poolHashrate) + '</div></div><div class="card">Miners online<div class="v">' + (ps.connectedMiners || 0) + '</div></div><div class="card">Network difficulty<div class="v">' + Number(ns.networkDifficulty || 0).toExponential(3) + '</div></div><div class="card">Network hashrate<div class="v">' + fmtH(ns.networkHashrate) + '</div></div><div class="card">Block height<div class="v">' + (ns.blockHeight || "-") + '</div></div><div class="card">Blocks found<div class="v">' + (p ? p.totalBlocks || 0 : 0) + "</div></div></div><p>Payouts daily at 00:00 ET (twice daily optional), from matured blocks (100 confirmations). Transparent t-addresses only.</p>", u));
  }
  if (path === "/start" && M === "GET") {
    return send(res, 200, page("Getting started", "<h2>Getting started</h2><ol><li>Log in and create a mining account (for example <code>acme</code>). Set its payout wallet (t1...).</li><li>Point each ASIC at the pool:<table><tr><th>Port</th><th>URL</th><th>Use</th></tr><tr><td>3033</td><td><code>stratum+tcp://" + esc(HOST) + ":3033</code></td><td>ASICs (Antminer Z15 / Z15 Pro / Z11)</td></tr><tr><td>3032</td><td><code>stratum+tcp://" + esc(HOST) + ":3032</code></td><td>Small / low-hashrate rigs</td></tr></table></li><li>Worker (username): <code>accountname.workername</code>, e.g. <code>acme.z15-rack1-01</code>. Password: <code>x</code>.</li><li>Your workers show up in your dashboard within a few minutes. Offline workers trigger an email alert.</li></ol>", u));
  }
  if (path === "/login") {
    if (M === "GET") return send(res, 200, page("Log in", '<h2>Log in</h2><form method="post" class="card"><input name="email" placeholder="Email" required><br><input type="password" name="password" placeholder="Password" required><br><button>Log in</button></form>'));
    if (limited("login:" + ip(req)) || limited("loginE:" + (f.email || "").toLowerCase())) return send(res, 429, page("Slow down", "<p>Too many attempts. Try again in 15 minutes.</p>"));
    const { rows: [usr] } = await db.query("SELECT * FROM portal.users WHERE lower(email)=lower($1) AND active", [f.email || ""]);
    if (!usr || !verifyPassword(f.password || "", usr.password_hash)) return send(res, 401, page("Log in", '<p class="err">Wrong email or password.</p><a href="/login">Try again</a>'));
    await audit(usr.id, "login", {}, req);
    return redirect(res, "/dashboard", { "set-cookie": await newSession(usr.id) });
  }
  if (path === "/logout" && M === "POST") { await db.query("DELETE FROM portal.sessions WHERE token_hash=$1", [sha256(cookie(req, "sid") || "")]); return redirect(res, "/", { "set-cookie": "sid=; Max-Age=0; Path=/" }); }
  if (path === "/signup") {
    const t = url.searchParams.get("invite") || f.invite || "";
    const { rows: [inv] } = await db.query("SELECT * FROM portal.invites WHERE token_hash=$1 AND uses < max_uses AND (expires_at IS NULL OR expires_at > now())", [sha256(t)]);
    if (!inv) return send(res, 404, page("Sign up", "<p>This signup link is invalid or used up. Ask Rogue Infrastructure for a new one.</p>"));
    let claim = null;
    if (inv.account_id) { const { rows: [ca] } = await db.query("SELECT * FROM portal.mining_accounts WHERE id=$1 AND user_id IS NULL", [inv.account_id]); if (!ca) return send(res, 404, page("Sign up", "<p>This account was already claimed.</p>")); claim = ca; }
    if (M === "GET") return send(res, 200, page("Sign up", "<h2>" + (claim ? "Claim your mining account <code>" + esc(claim.name) + "</code>" : "Create your account") + "</h2><p>Your pool fee: <b>" + pct(inv.fee_bps) + '</b> (locked to your account).</p><form method="post" class="card"><input type="hidden" name="invite" value="' + esc(t) + '"><input name="email" placeholder="Email" required><br><input type="password" name="password" placeholder="Password (12+ characters)" required><br>' + (claim ? "" : '<input name="account" placeholder="Mining account name (a-z, 0-9, _ -)" required><br>') + '<input name="address" placeholder="Payout wallet t1... (optional now)" size="40"><br><button>Create account</button></form>'));
    if (limited("signup:" + ip(req), 5)) return send(res, 429, page("Slow down", "<p>Too many attempts.</p>"));
    const email = (f.email || "").trim().toLowerCase(), acct = claim ? claim.name : (f.account || "").trim().toLowerCase();
    const errs = [];
    if (!EMAIL_RE.test(email)) errs.push("Enter a valid email"); const pp = passwordProblem(f.password); if (pp) errs.push(pp);
    if (!ACCOUNT_RE.test(acct)) errs.push("Account name: 3-32 chars, a-z 0-9 _ -");
    let addr = null; if (f.address) { const v = validateTAddress(f.address); if (!v.ok) errs.push("Wallet: " + v.reason); else addr = v.address; }
    const { rows: ex } = claim ? await db.query("SELECT 1 FROM portal.users WHERE lower(email)=$1", [email]) : await db.query("SELECT 1 FROM portal.users WHERE lower(email)=$1 UNION ALL SELECT 1 FROM portal.mining_accounts WHERE name=$2", [email, acct]);
    if (ex.length) errs.push("Email or account name already taken");
    if (errs.length) return send(res, 400, page("Sign up", '<p class="err">' + errs.map(esc).join("<br>") + '</p><a href="/signup?invite=' + esc(encodeURIComponent(t)) + '">Back</a>'));
    const fee = email === OWNER_EMAIL ? 0 : inv.fee_bps;
    const { rows: [nu] } = await db.query("INSERT INTO portal.users (email, password_hash, role, fee_bps, invite_id) VALUES ($1,$2,$3,$4,$5) RETURNING id", [email, hashPassword(f.password), inv.role, fee, inv.id]);
    if (claim) await db.query("UPDATE portal.mining_accounts SET user_id=$1, fee_bps=$2, payout_address=COALESCE($3, payout_address), wallet_changed_at=CASE WHEN $3::text IS NULL THEN wallet_changed_at ELSE now() END WHERE id=$4 AND user_id IS NULL", [nu.id, fee, addr, claim.id]);
    else await db.query("INSERT INTO portal.mining_accounts (user_id, name, payout_address, fee_bps) VALUES ($1,$2,$3,$4)", [nu.id, acct, addr, fee]);
    await db.query("UPDATE portal.invites SET uses = uses + 1 WHERE id=$1", [inv.id]);
    await audit(nu.id, "signup", { invite: inv.id, fee_bps: fee, account: acct }, req);
    return redirect(res, "/dashboard", { "set-cookie": await newSession(nu.id) });
  }
  if (path === "/set-password") {
    const t = url.searchParams.get("t") || f.t || "";
    const { rows: [pt] } = await db.query("SELECT * FROM portal.password_tokens WHERE token_hash=$1 AND NOT used AND expires_at > now()", [sha256(t)]);
    if (!pt) return send(res, 404, page("Set password", "<p>Link invalid or expired.</p>"));
    if (M === "GET") return send(res, 200, page("Set password", '<form method="post" class="card"><input type="hidden" name="t" value="' + esc(t) + '"><input type="password" name="password" placeholder="New password (12+ characters)" required><button>Set password</button></form>'));
    const pp = passwordProblem(f.password); if (pp) return send(res, 400, page("Set password", '<p class="err">' + pp + "</p>"));
    await db.query("UPDATE portal.users SET password_hash=$1 WHERE id=$2", [hashPassword(f.password), pt.user_id]);
    await db.query("UPDATE portal.password_tokens SET used=true WHERE token_hash=$1", [sha256(t)]);
    await db.query("DELETE FROM portal.sessions WHERE user_id=$1", [pt.user_id]);
    await audit(pt.user_id, "password_set", {}, req);
    return redirect(res, "/login");
  }
  const wm = path.match(/^\/watch\/([A-Za-z0-9_-]{20,})$/);
  if (wm && M === "GET") {
    const { rows: [w] } = await db.query("SELECT a.* FROM portal.watchers w JOIN portal.mining_accounts a ON a.id=w.account_id WHERE w.token_hash=$1 AND NOT w.revoked", [sha256(wm[1])]);
    if (!w) return send(res, 404, page("Watcher", "<p>Link invalid or revoked.</p>"));
    return send(res, 200, page(w.name, await accountView(w, { watch: true }), null));
  }
  if (!u) return redirect(res, "/login");
  if (path === "/dashboard" && M === "GET") {
    const { rows: accts } = await db.query("SELECT * FROM portal.mining_accounts WHERE user_id=$1 ORDER BY name", [u.id]);
    const bal = await balances(db);
    return send(res, 200, page("My accounts", "<h2>My mining accounts</h2><p>Fee tier: <b>" + pct(u.fee_bps) + "</b></p><table><tr><th>Account</th><th>Wallet</th><th>Unpaid ZEC</th><th>Payouts</th></tr>" + accts.map(a => '<tr><td><a href="/account/' + esc(a.name) + '">' + esc(a.name) + "</a></td><td>" + esc(a.payout_address || "not set") + "</td><td>" + zatToZec((bal.find(b => b.account === a.name) || { zat: 0n }).zat) + "</td><td>" + (a.payout_frequency === "twice" ? "twice daily" : "daily") + "</td></tr>").join("") + '</table><form method="post" action="/accounts" class="card"><input type="hidden" name="csrf" value="' + esc(u.csrf) + '">New sub-account: <input name="name" placeholder="name" required> <button>Create</button></form>', u));
  }
  if (path === "/accounts" && M === "POST") {
    const n = (f.name || "").trim().toLowerCase();
    if (!ACCOUNT_RE.test(n)) return send(res, 400, page("Error", '<p class="err">Account name: 3-32 chars, a-z 0-9 _ -</p>', u));
    const { rows: c } = await db.query("SELECT count(*)::int n FROM portal.mining_accounts WHERE user_id=$1", [u.id]); if (c[0].n >= 50) return send(res, 400, page("Error", "<p>Limit reached</p>", u));
    try { await db.query("INSERT INTO portal.mining_accounts (user_id, name, fee_bps) VALUES ($1,$2,$3)", [u.id, n, u.fee_bps]); } catch { return send(res, 400, page("Error", '<p class="err">Name taken</p>', u)); }
    await audit(u.id, "subaccount_create", { name: n }, req); return redirect(res, "/account/" + n);
  }
  const am = path.match(/^\/account\/([a-z0-9_-]{3,32})(\/[a-z/]+)?$/);
  if (am) {
    const a = await ownedAccount(u, am[1]); if (!a) return send(res, 404, page("Not found", "<p>No such account</p>", u));
    const sub = am[2] || "";
    if (sub === "" && M === "GET") return send(res, 200, page(a.name, await accountView(a, { user: u, msg: url.searchParams.get("msg"), ok: url.searchParams.get("ok") === "1" }), u));
    if (sub === "/wallet" && M === "POST") {
      const v = validateTAddress(f.address || "");
      if (!verifyPassword(f.password || "", u.password_hash)) return redirect(res, "/account/" + a.name + "?msg=" + encodeURIComponent("Wrong password"));
      if (!v.ok) return redirect(res, "/account/" + a.name + "?msg=" + encodeURIComponent("Wallet rejected: " + v.reason));
      await db.query("UPDATE portal.mining_accounts SET payout_address=$1, wallet_changed_at=now() WHERE id=$2", [v.address, a.id]);
      await audit(u.id, "wallet_change", { account: a.name, from: a.payout_address, to: v.address }, req);
      if (a.payout_address) await db.query("INSERT INTO portal.alerts_outbox (user_id, subject, body) VALUES ($1,$2,$3)", [a.user_id, "Payout wallet changed: " + a.name, "The payout wallet for " + a.name + " was changed to " + v.address + ". If this wasn't you, contact Rogue Infrastructure now."]);
      return redirect(res, "/account/" + a.name + "?ok=1&msg=" + encodeURIComponent("Wallet saved. Payouts to it start after 24 hours."));
    }
    if (sub === "/frequency" && M === "POST") {
      const fr = f.frequency === "twice" ? "twice" : "daily";
      await db.query("UPDATE portal.mining_accounts SET payout_frequency=$1 WHERE id=$2", [fr, a.id]); await audit(u.id, "payout_frequency", { account: a.name, fr }, req);
      return redirect(res, "/account/" + a.name + "?ok=1&msg=" + encodeURIComponent("Payout schedule saved"));
    }
    if (sub === "/watchers" && M === "POST") {
      const t = token(24); await db.query("INSERT INTO portal.watchers (account_id, token_hash, label) VALUES ($1,$2,$3)", [a.id, sha256(t), (f.label || "").slice(0, 60)]);
      await audit(u.id, "watcher_create", { account: a.name }, req);
      return send(res, 200, page("Watcher link", '<p>Share this read-only link (shown once):</p><p><code>https://' + esc(HOST) + "/watch/" + esc(t) + '</code></p><a href="/account/' + esc(a.name) + '">Back</a>', u));
    }
    if (sub === "/watchers/revoke" && M === "POST") { await db.query("UPDATE portal.watchers SET revoked=true WHERE id=$1 AND account_id=$2", [Number(f.id), a.id]); return redirect(res, "/account/" + a.name); }
  }
  if (path.startsWith("/admin")) {
    if (!isAdmin(u)) return send(res, 403, page("Forbidden", "<p>Admins only</p>", u));
    if (path === "/admin" && M === "GET") {
      const { rows: users } = await db.query("SELECT id, email, role, fee_bps, active FROM portal.users ORDER BY id");
      const { rows: allA } = await db.query("SELECT user_id, name FROM portal.mining_accounts ORDER BY name");
      for (const x of users) x.accts = allA.filter(a => a.user_id === x.id).map(a => a.name).join(", ");
      const { rows: accts2 } = await db.query("SELECT a.id, a.name, a.client_name, a.plan, a.fee_bps, a.user_id, u.email FROM portal.mining_accounts a LEFT JOIN portal.users u ON u.id=a.user_id ORDER BY a.name");
      const { rows: uc } = await db.query("SELECT account_id, count(*)::int n FROM portal.units GROUP BY account_id"); const unitCount = new Map(uc.map(r => [r.account_id, r.n]));
      const { rows: invs } = await db.query("SELECT id, fee_bps, role, note, uses, max_uses, expires_at FROM portal.invites ORDER BY id DESC LIMIT 50");
      const { rows: batches } = await db.query("SELECT id, slot, status, created_at, txids FROM portal.payout_batches ORDER BY id DESC LIMIT 20");
      let hot = "unknown"; if (env.POOL_HOT_WALLET) { try { const b = await zebra("getaddressbalance", [{ addresses: [env.POOL_HOT_WALLET] }]); hot = zatToZec(BigInt(b.balance)) + " ZEC"; } catch (e) { hot = "node not ready"; } }
      const owed = (await balances(db)).reduce((s, b) => s + (b.zat > 0n ? b.zat : 0n), 0n), fees = await feeBalances(db);
      const c = '<input type="hidden" name="csrf" value="' + esc(u.csrf) + '">';
      return send(res, 200, page("Admin", '<h2>Admin</h2><div class="cards"><div class="card">Hot wallet ' + esc(env.POOL_HOT_WALLET || "(not set)") + '<div class="v">' + esc(hot) + '</div></div><div class="card">Owed to miners<div class="v">' + zatToZec(owed) + " ZEC</div></div>" + fees.map(x => '<div class="card">Fee wallet ' + esc(x.address.slice(0, 10)) + '...<div class="v">' + zatToZec(x.zat) + " ZEC</div></div>").join("") + "</div>" +
        "<h3>Users</h3><table><tr><th>Email</th><th>Role</th><th>Fee</th><th>Accounts</th><th>Edit</th></tr>" + users.map(x => "<tr><td>" + esc(x.email) + "</td><td>" + esc(x.role) + "</td><td>" + pct(x.fee_bps) + "</td><td>" + esc(x.accts) + '</td><td><form method="post" action="/admin/user">' + c + '<input type="hidden" name="id" value="' + x.id + '"><select name="role">' + ["client", "managed", "admin", "owner"].map(r => "<option" + (r === x.role ? " selected" : "") + ">" + r + "</option>").join("") + '</select><input name="fee_pct" size="4" value="' + x.fee_bps / 100 + '">% <label><input type="checkbox" name="apply_accounts" checked>apply to accounts</label><button>Save</button></form></td></tr>').join("") + "</table>" +
        "<h3>Mining accounts</h3><table><tr><th>Account</th><th>Client</th><th>Owner</th><th>Plan</th><th>Fee</th><th>Units</th><th>Edit / claim link</th></tr>" + accts2.map(x => "<tr><td>" + esc(x.name) + "</td><td>" + esc(x.client_name) + "</td><td>" + esc(x.email || "pending") + "</td><td>" + esc(x.plan) + "</td><td>" + pct(x.fee_bps) + "</td><td>" + (unitCount.get(x.id) || 0) + '</td><td><form method="post" action="/admin/account">' + c + '<input type="hidden" name="id" value="' + x.id + '"><select name="plan">' + ["Management", "Insurance", "-"].map(p => "<option" + (p === x.plan ? " selected" : "") + ">" + p + "</option>").join("") + '</select><input name="fee_pct" size="4" value="' + x.fee_bps / 100 + '">%<button>Save</button></form>' + (x.user_id ? "" : '<form method="post" action="/admin/claim">' + c + '<input type="hidden" name="id" value="' + x.id + '"><button>Claim link</button></form>') + "</td></tr>").join("") + "</table>" +
        '<h3>Signup links</h3><form method="post" action="/admin/invite" class="card">' + c + 'Fee % <input name="fee_pct" size="4" value="1"> Role <select name="role"><option>client</option><option>managed</option><option>admin</option></select> Uses <input name="max_uses" size="3" value="1"> Valid days <input name="days" size="3" value="14"> Note <input name="note" placeholder="client / deal"><button>Create link</button><br><small>Defaults: managed 6%, client 1%, admin 1%, ' + esc(OWNER_EMAIL) + " 0%. Fees go only to the two fee wallets (3.5 : 2.5).</small></form>" +
        "<table><tr><th>#</th><th>Fee</th><th>Role</th><th>Note</th><th>Used</th><th>Expires</th></tr>" + invs.map(i => "<tr><td>" + i.id + "</td><td>" + pct(i.fee_bps) + "</td><td>" + esc(i.role) + "</td><td>" + esc(i.note) + "</td><td>" + i.uses + "/" + i.max_uses + "</td><td>" + (i.expires_at ? new Date(i.expires_at).toISOString().slice(0, 10) : "-") + "</td></tr>").join("") + "</table>" +
        '<h3>Units (hosted machines)</h3><form method="post" action="/admin/unit" class="card">' + c + '<input name="account" placeholder="account" required> <input name="worker" placeholder="worker name" required> <input name="model" placeholder="Antminer Z15 Pro"> <input name="label" placeholder="rack/slot"><button>Assign unit</button></form>' +
        "<h3>Payout batches</h3><table><tr><th>#</th><th>Slot</th><th>Status</th><th>Created</th><th></th></tr>" + batches.map(b => "<tr><td>" + b.id + "</td><td>" + b.slot + "</td><td>" + b.status + "</td><td>" + new Date(b.created_at).toLocaleString("en-US", { timeZone: "America/New_York" }) + "</td><td>" + (b.status === "pending" ? '<form method="post" action="/admin/batch">' + c + '<input type="hidden" name="id" value="' + b.id + '"><button name="do" value="approve">Approve</button><button name="do" value="cancel">Cancel</button></form>' : esc(b.txids || "")) + "</td></tr>").join("") + "</table>", u));
    }
    if (path === "/admin/user" && M === "POST") {
      const fee = Math.round(Number(f.fee_pct) * 100), role = ["client", "managed", "admin", "owner"].includes(f.role) ? f.role : "client";
      if (!(fee >= 0 && fee <= MAX_FEE_BPS)) return send(res, 400, page("Error", "<p>Fee must be 0-20%</p>", u));
      if (role === "owner" && u.role !== "owner") return send(res, 403, page("Error", "<p>Only the owner can grant owner</p>", u));
      await db.query("UPDATE portal.users SET role=$1, fee_bps=$2 WHERE id=$3", [role, fee, Number(f.id)]);
      if (f.apply_accounts) await db.query("UPDATE portal.mining_accounts SET fee_bps=$1 WHERE user_id=$2", [fee, Number(f.id)]);
      await audit(u.id, "admin_user_edit", { id: f.id, role, fee }, req); return redirect(res, "/admin");
    }
    if (path === "/admin/invite" && M === "POST") {
      const fee = Math.round(Number(f.fee_pct) * 100); if (!(fee >= 0 && fee <= MAX_FEE_BPS)) return send(res, 400, page("Error", "<p>Fee must be 0-20%</p>", u));
      const role = ["client", "managed", "admin"].includes(f.role) ? f.role : "client";
      const t = token(24);
      await db.query("INSERT INTO portal.invites (token_hash, fee_bps, role, note, created_by, max_uses, expires_at) VALUES ($1,$2,$3,$4,$5,$6, now() + ($7 || ' days')::interval)", [sha256(t), fee, role, (f.note || "").slice(0, 120), u.id, Math.max(1, Math.min(1000, Number(f.max_uses) || 1)), String(Math.max(1, Math.min(365, Number(f.days) || 14)))]);
      await audit(u.id, "invite_create", { fee, role }, req);
      return send(res, 200, page("Signup link", "<p>Signup link (" + pct(fee) + ", " + esc(role) + ") - shown once:</p><p><code>https://" + esc(HOST) + "/signup?invite=" + esc(t) + '</code></p><a href="/admin">Back</a>', u));
    }
    if (path === "/admin/account" && M === "POST") {
      const fee = Math.round(Number(f.fee_pct) * 100); if (!(fee >= 0 && fee <= MAX_FEE_BPS)) return send(res, 400, page("Error", "<p>Fee must be 0-20%</p>", u));
      const plan = ["Management", "Insurance", "-"].includes(f.plan) ? f.plan : "-";
      await db.query("UPDATE portal.mining_accounts SET plan=$1, fee_bps=$2 WHERE id=$3", [plan, fee, Number(f.id)]);
      await audit(u.id, "admin_account_edit", { id: f.id, plan, fee }, req); return redirect(res, "/admin");
    }
    if (path === "/admin/claim" && M === "POST") {
      const { rows: [a] } = await db.query("SELECT id, name, fee_bps FROM portal.mining_accounts WHERE id=$1 AND user_id IS NULL", [Number(f.id)]);
      if (!a) return send(res, 400, page("Error", "<p>Account already claimed</p>", u));
      const t = token(24);
      await db.query("INSERT INTO portal.invites (token_hash, fee_bps, role, note, created_by, max_uses, expires_at, account_id) VALUES ($1,$2,'client',$3,$4,1, now() + interval '30 days', $5)", [sha256(t), a.fee_bps, "claim " + a.name, u.id, a.id]);
      await audit(u.id, "claim_link_create", { account: a.name }, req);
      return send(res, 200, page("Claim link", "<p>Claim link for <b>" + esc(a.name) + "</b> (" + pct(a.fee_bps) + ") - shown once, valid 30 days:</p><p><code>https://" + esc(HOST) + "/signup?invite=" + esc(t) + '</code></p><a href="/admin">Back</a>', u));
    }
    if (path === "/admin/unit" && M === "POST") {
      const { rows: [a] } = await db.query("SELECT id FROM portal.mining_accounts WHERE name=$1", [(f.account || "").toLowerCase()]);
      if (!a) return send(res, 400, page("Error", "<p>No such account</p>", u));
      await db.query("INSERT INTO portal.units (account_id, worker, model, label) VALUES ($1,$2,$3,$4)", [a.id, (f.worker || "").slice(0, 64), (f.model || "").slice(0, 64), (f.label || "").slice(0, 64)]);
      await audit(u.id, "unit_assign", f, req); return redirect(res, "/admin");
    }
    if (path === "/admin/batch" && M === "POST") {
      const st = f.do === "approve" ? "approved" : "cancelled";
      await db.query("UPDATE portal.payout_batches SET status=$1, approved_by=$2 WHERE id=$3 AND status='pending'", [st, u.id, Number(f.id)]);
      if (st === "cancelled") await db.query("UPDATE portal.payouts SET status='cancelled' WHERE batch_id=$1", [Number(f.id)]);
      await audit(u.id, "batch_" + st, { id: f.id }, req); return redirect(res, "/admin");
    }
  }
  return send(res, 404, page("Not found", "<p>Not found</p>", u));
}

async function internal(req, res) {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/internal/stratum-auth") {
    const n = (url.searchParams.get("user") || "").toLowerCase();
    const { rows } = await db.query("SELECT 1 FROM portal.mining_accounts a LEFT JOIN portal.users u ON u.id=a.user_id WHERE a.name=$1 AND a.active AND (u.id IS NULL OR u.active)", [n]);
    res.writeHead(rows.length ? 200 : 403); return res.end();
  }
  res.writeHead(404); res.end();
}
// Payout API for the signer on Leanna's Mini. Bearer token must match PAYOUT_API_TOKEN.
async function payoutApi(req, res) {
  const want = Buffer.from("Bearer " + (env.PAYOUT_API_TOKEN || "")), got = Buffer.from(req.headers.authorization || "");
  if (!env.PAYOUT_API_TOKEN || want.length !== got.length || !timingSafeEqual(want, got)) { res.writeHead(401); return res.end(); }
  const url = new URL(req.url, "http://x"); const b = req.method === "POST" ? JSON.parse((await body(req)) || "{}") : {};
  const role = currentRole();
  if (url.pathname === "/payout/role") return json(res, 200, role);
  // Fencing: only the lease-holding primary serves payouts, and only for the epoch the signer saw at the witness.
  if (role.role !== "primary" || (env.ROLE_FILE && String(req.headers["x-lease-epoch"]) !== String(role.epoch))) return json(res, 409, { error: "not primary for this epoch", role });
  if (url.pathname === "/payout/prepare" && req.method === "POST") return json(res, 200, await createBatch(db, b.slot));
  if (url.pathname === "/payout/next" && req.method === "GET") {
    const { rows: [bt] } = await db.query("SELECT id, slot, payload FROM portal.payout_batches WHERE status='approved' ORDER BY id LIMIT 1");
    return json(res, 200, bt ? { id: bt.id, slot: bt.slot, plan: JSON.parse(bt.payload) } : { id: null });
  }
  if (url.pathname === "/payout/utxos" && req.method === "GET") return json(res, 200, await zebra("getaddressutxos", [{ addresses: [env.POOL_HOT_WALLET] }]));
  if (url.pathname === "/payout/height" && req.method === "GET") return json(res, 200, { height: await zebra("getblockcount") });
  if (url.pathname === "/payout/broadcast" && req.method === "POST") {
    if (!/^[0-9a-f]+$/i.test(b.hex || "")) return json(res, 400, { error: "hex" });
    try { return json(res, 200, { txid: await zebra("sendrawtransaction", [b.hex]) }); } catch (e) { return json(res, 400, { error: String(e.message) }); }
  }
  if (url.pathname === "/payout/result" && req.method === "POST") {
    const ok = b.status === "sent"; const txids = Array.isArray(b.txids) ? b.txids.filter(t => /^[0-9a-f]{64}$/i.test(t)) : [];
    await db.query("UPDATE portal.payout_batches SET status=$1, txids=$2, completed_at=now() WHERE id=$3 AND status='approved'", [ok ? "sent" : "failed", txids.join(","), Number(b.id)]);
    if (ok && b.addressTx) for (const [addr, txid] of Object.entries(b.addressTx)) await db.query("UPDATE portal.payouts SET status='sent', txid=$1 WHERE batch_id=$2 AND address=$3", [String(txid), Number(b.id), addr]);
    if (!ok) await db.query("UPDATE portal.payouts SET status='failed' WHERE batch_id=$1", [Number(b.id)]); // failed -> balances return, retried next run
    return json(res, 200, { ok: true });
  }
  res.writeHead(404); res.end();
}
const wrap = fn => (req, res) => fn(req, res).catch(e => { console.error(e); if (!res.headersSent) { res.writeHead(500); res.end("error"); } });
return { handle: wrap(handle), internal: wrap(internal), payoutApi: wrap(payoutApi) };
}

if (import.meta.url === "file://" + process.argv[1]) {
  const db = new pg.Pool({ connectionString: env.DATABASE_URL, max: 10 });
  const app = makeApp(db);
  http.createServer(app.handle).listen(8090, "127.0.0.1");
  http.createServer(app.internal).listen(8091, "127.0.0.1");
  if (env.PAYOUT_LISTEN) { const [h, p] = env.PAYOUT_LISTEN.split(":"); http.createServer(app.payoutApi).listen(Number(p), h); }
  const loop = (fn, ms) => { const run = () => currentRole().role === "primary" ? fn(db).catch(e => console.error(fn.name, e.message)) : null; run(); setInterval(run, ms); };
  loop(sampleOnce, 5 * 60 * 1000); loop(processBlocks, 10 * 60 * 1000);
  console.log("portal up: 127.0.0.1:8090 site, 127.0.0.1:8091 stratum-auth" + (env.PAYOUT_LISTEN ? ", " + env.PAYOUT_LISTEN + " payout API" : ""));
}
