// Admin CLI (run inside the portal container):
//   node src/cli.mjs create-user <email> <role> [accountName]   -> prints a one-time set-password link
//   node src/cli.mjs reset-link <email>
//   node src/cli.mjs prepare-batch [midday|midnight]
import pg from "pg";
import { sha256, token, ACCOUNT_RE } from "./auth.mjs";
import { defaultFeeBps } from "./fees.mjs";
import { createBatch } from "./services.mjs";
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const HOST = process.env.PUBLIC_HOST || "mining.rogueinfrastructure.com";
const [cmd, a1, a2, a3] = process.argv.slice(2);
async function link(uid) { const t = token(); await db.query("INSERT INTO portal.password_tokens (token_hash, user_id, expires_at) VALUES ($1,$2, now() + interval '48 hours')", [sha256(t), uid]); return "https://" + HOST + "/set-password?t=" + t; }
if (cmd === "create-user") {
  const email = a1.toLowerCase(), role = a2 || "client", fee = defaultFeeBps(role, email);
  const { rows: [u] } = await db.query("INSERT INTO portal.users (email, role, fee_bps) VALUES ($1,$2,$3) RETURNING id", [email, role, fee]);
  if (a3) { if (!ACCOUNT_RE.test(a3)) throw new Error("bad account name"); await db.query("INSERT INTO portal.mining_accounts (user_id, name, fee_bps) VALUES ($1,$2,$3)", [u.id, a3, fee]); }
  console.log("user", u.id, role, "fee_bps", fee, "\nset-password link (48h):", await link(u.id));
} else if (cmd === "reset-link") {
  const { rows: [u] } = await db.query("SELECT id FROM portal.users WHERE lower(email)=lower($1)", [a1]); console.log(await link(u.id));
} else if (cmd === "prepare-batch") { console.log(await createBatch(db, a1)); }
else console.log("commands: create-user, reset-link, prepare-batch");
await db.end();
