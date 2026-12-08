// Background services: Miningcore stats sampler, offline-worker alerts, block maturity + PPLNS crediting,
// payout batch creation. All amounts in zatoshi (BigInt / BIGINT).
import { creditBlock } from "./pplns.mjs";
import { FEE_WALLETS } from "./fees.mjs";
import { planPayout, COINBASE_MATURITY, runSlotET } from "./payout.mjs";
const env = process.env;
export const POOL_ID = env.POOL_ID || "zec1";
const MC = env.MININGCORE_API || "http://127.0.0.1:4000";
export async function mc(path) {
  const r = await fetch(MC + path, { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error("miningcore " + r.status);
  return r.json();
}
export async function zebra(method, params = []) {
  const auth = "Basic " + Buffer.from((env.ZEBRA_RPC_USER || "") + ":" + (env.ZEBRA_RPC_PASSWORD || "")).toString("base64");
  const r = await fetch(env.ZEBRA_RPC_URL || "http://127.0.0.1:8232", { method: "POST", headers: { "content-type": "application/json", authorization: auth },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(10000) });
  const j = await r.json(); if (j.error) throw new Error(method + ": " + j.error.message); return j.result;
}
export const zecToZat = v => BigInt(Math.round(Number(v) * 1e8));
export const zatToZec = z => (Number(BigInt(z)) / 1e8).toFixed(8);
const OFFLINE_MIN = Number(env.OFFLINE_MINUTES || 15);

export async function sampleOnce(db) {
  const { rows: accts } = await db.query("SELECT a.id, a.name, a.user_id, u.email, u.alert_email FROM portal.mining_accounts a LEFT JOIN portal.users u ON u.id=a.user_id WHERE a.active");
  for (const a of accts) {
    let st; try { st = await mc("/api/pools/" + POOL_ID + "/miners/" + encodeURIComponent(a.name)); } catch { continue; }
    const workers = (st.performance && st.performance.workers) || {};
    let total = 0;
    for (const [w, v] of Object.entries(workers)) {
      total += v.hashrate || 0;
      await db.query("INSERT INTO portal.hashrate_samples (account, worker, hashrate) VALUES ($1,$2,$3)", [a.name, w, v.hashrate || 0]);
      // auto-register rigs we haven't seen (site Melrose by default) so owners see every machine
      const { rows: known } = await db.query("SELECT 1 FROM portal.units WHERE account_id=$1 AND worker=$2", [a.id, w]);
      if (!known.length) await db.query("INSERT INTO portal.units (account_id, worker, model, site) VALUES ($1,$2,$3,$4)", [a.id, w, null, process.env.DEFAULT_SITE || "Melrose"]);
      await db.query("INSERT INTO portal.worker_status (account, worker, hashrate, last_share_at, online, alerted) VALUES ($1,$2,$3,now(),true,false) ON CONFLICT (account, worker) DO UPDATE SET hashrate=$3, last_share_at=now(), online=true, alerted=false", [a.name, w, v.hashrate || 0]);
    }
    await db.query("INSERT INTO portal.hashrate_samples (account, worker, hashrate) VALUES ($1,'',$2)", [a.name, total]);
    // workers not reported in the current window -> offline after OFFLINE_MIN
    const { rows: gone } = await db.query("SELECT worker FROM portal.worker_status WHERE account=$1 AND online AND last_share_at < now() - ($2 || ' minutes')::interval", [a.name, String(OFFLINE_MIN)]);
    for (const g of gone) {
      await db.query("UPDATE portal.worker_status SET online=false, hashrate=0 WHERE account=$1 AND worker=$2", [a.name, g.worker]);
      await db.query("UPDATE portal.worker_status SET alerted=true WHERE account=$1 AND worker=$2", [a.name, g.worker]);
      if (a.user_id && a.alert_email) await db.query("INSERT INTO portal.alerts_outbox (user_id, subject, body) VALUES ($1,$2,$3)", [a.user_id,
        "Worker offline: " + a.name + "." + g.worker, "No shares from " + a.name + "." + g.worker + " for " + OFFLINE_MIN + " minutes."]);
    }
  }
  await db.query("DELETE FROM portal.hashrate_samples WHERE sampled_at < now() - interval '35 days'");
}

// Blocks found by Miningcore (public.blocks). Credit at maturity (>= 100 confirmations, hash still on main chain).
export async function processBlocks(db) {
  const { rows: blocks } = await db.query("SELECT b.blockheight, b.hash, b.reward, b.networkdifficulty, b.created FROM public.blocks b LEFT JOIN portal.processed_blocks p ON p.block_hash=b.hash WHERE b.poolid=$1 AND p.block_hash IS NULL AND b.hash IS NOT NULL ORDER BY b.blockheight", [POOL_ID]);
  for (const b of blocks) {
    let blk; try { blk = await zebra("getblock", [b.hash, 1]); } catch { blk = null; }
    if (!blk || blk.confirmations < 0) { await db.query("INSERT INTO portal.processed_blocks VALUES ($1,$2,0,'orphaned')", [b.hash, b.blockheight]); continue; }
    if (blk.confirmations < COINBASE_MATURITY) continue;
    const reward = zecToZat(b.reward);
    const { rows: shares } = await db.query("SELECT miner, difficulty FROM public.shares WHERE poolid=$1 AND created <= $2 ORDER BY created DESC LIMIT 500000", [POOL_ID, b.created]);
    const { rows: accts } = await db.query("SELECT name, fee_bps FROM portal.mining_accounts");
    const res = creditBlock(reward, shares.map(s => ({ miner: s.miner, difficulty: Number(s.difficulty) })), Number(b.networkdifficulty), new Map(accts.map(a => [a.name, { feeBps: a.fee_bps }])));
    await db.query("BEGIN");
    try {
      for (const c of res.credits) await db.query("INSERT INTO portal.credits (block_hash, height, account, gross_zat, fee_zat, net_zat) VALUES ($1,$2,$3,$4,$5,$6)", [b.hash, b.blockheight, c.miner, c.gross.toString(), c.fee.toString(), c.net.toString()]);
      for (const f of res.feeSplit) await db.query("INSERT INTO portal.fee_credits (block_hash, address, zat) VALUES ($1,$2,$3)", [b.hash, f.address, f.zat.toString()]);
      await db.query("INSERT INTO portal.processed_blocks VALUES ($1,$2,$3,'credited')", [b.hash, b.blockheight, reward.toString()]);
      await db.query("COMMIT");
    } catch (e) { await db.query("ROLLBACK"); throw e; }
  }
}

export async function balances(db) {
  const { rows: accts } = await db.query("SELECT name, payout_address, payout_frequency, wallet_changed_at FROM portal.mining_accounts");
  const { rows: cr } = await db.query("SELECT account, SUM(net_zat) AS s FROM portal.credits GROUP BY account");
  const { rows: pd } = await db.query("SELECT account, SUM(zat) AS s FROM portal.payouts WHERE status IN ('pending','sent') GROUP BY account");
  const E = new Map(cr.map(r => [r.account, BigInt(r.s)])), Pd = new Map(pd.map(r => [r.account, BigInt(r.s)]));
  const rows = accts.map(a => ({ account: a.name, address: a.payout_address, frequency: a.payout_frequency, wallet_changed_at: a.wallet_changed_at, earned: E.get(a.name) || 0n, paid: Pd.get(a.name) || 0n }));
  return rows.map(r => ({ account: r.account, address: r.address, frequency: r.frequency, walletChangedAt: r.wallet_changed_at, zat: BigInt(r.earned) - BigInt(r.paid) }));
}
export async function feeBalances(db) {
  const out = [];
  for (const w of FEE_WALLETS) {
    const { rows: [e] } = await db.query("SELECT COALESCE(SUM(zat),0) AS s FROM portal.fee_credits WHERE address=$1", [w.address]);
    const { rows: [p] } = await db.query("SELECT COALESCE(SUM(zat),0) AS s FROM portal.payouts WHERE account=$1 AND status IN ('pending','sent')", ["fee:" + w.address]);
    out.push({ address: w.address, zat: BigInt(e.s) - BigInt(p.s) });
  }
  return out;
}
// Build a batch for the current slot. Wallet changes in the last 24h hold that account's payout (anti-takeover).
export async function createBatch(db, slot = runSlotET(), autoApprove = env.PAYOUT_AUTO_APPROVE === "1") {
  const { rows: open } = await db.query("SELECT id FROM portal.payout_batches WHERE status IN ('pending','approved')");
  if (open.length) return { skipped: "a batch is already open", id: open[0].id };
  const bal = (await balances(db)).filter(b => b.zat > 0n).map(b => (b.walletChangedAt && Date.now() - new Date(b.walletChangedAt).getTime() < 86400000) ? { ...b, address: null } : b);
  const plan = planPayout(bal, await feeBalances(db), slot);
  if (!plan.txs.length) return { skipped: "nothing to pay", rolled: plan.rolled.length };
  const payload = JSON.stringify(plan, (k, v) => typeof v === "bigint" ? v.toString() : v);
  const { rows: [b] } = await db.query("INSERT INTO portal.payout_batches (slot, status, payload) VALUES ($1,$2,$3) RETURNING id", [slot, autoApprove ? "approved" : "pending", payload]);
  for (const tx of plan.txs) for (const o of tx.outputs) for (const acct of o.accounts) {
    const share = o.accounts.length === 1 ? o.zat : (bal.find(x => x.account === acct) || { zat: 0n }).zat;
    await db.query("INSERT INTO portal.payouts (batch_id, account, address, zat) VALUES ($1,$2,$3,$4)", [b.id, acct, o.address, share.toString()]);
  }
  return { id: b.id, status: autoApprove ? "approved" : "pending", txs: plan.txs.length };
}
