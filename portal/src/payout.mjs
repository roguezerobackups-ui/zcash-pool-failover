// Payout planning. Default: daily at 00:00 America/New_York. Accounts that opt into "twice" are also
// paid at 12:00 ET. No minimum, but balances that can't cover their ZIP-317 cost roll over.
// Only matured rewards (coinbase >= 100 confirmations) are ever in a balance.
export const COINBASE_MATURITY = 100;
export const ZIP317 = { marginal: 5000n, grace: 2 };
export const MAX_OUTPUTS_PER_TX = 250;
// ZIP-317 for transparent-only tx: marginal * max(grace, nIn, nOut) (P2PKH in ~150B = 1 action, out ~34B = 1 action)
export function zip317Fee(nIn, nOut) { return ZIP317.marginal * BigInt(Math.max(ZIP317.grace, nIn, nOut)); }
export function runSlotET(date = new Date()) {
  const h = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", hour: "2-digit" }).format(date));
  return h >= 6 && h < 18 ? "midday" : "midnight";
}
// balances: [{ account, address, zat: BigInt, frequency: "daily"|"twice" }]; feeWallets: [{address, zat}] (fees swept at midnight)
export function planPayout(balances, feeWallets, slot) {
  const payees = [], rolled = [];
  const users = balances.filter(b => slot === "midnight" || b.frequency === "twice");
  const fees = slot === "midnight" ? feeWallets.map(f => ({ account: "fee:" + f.address, address: f.address, zat: f.zat, kind: "fee" })) : [];
  for (const p of [...users, ...fees]) {
    if (!p.address) { rolled.push({ account: p.account, zat: p.zat, reason: "no payout wallet set" }); continue; }
    if (p.zat <= ZIP317.marginal) { rolled.push({ account: p.account, zat: p.zat, reason: "below network fee, rolls over" }); continue; }
    payees.push(p);
  }
  const byAddr = new Map();
  for (const p of payees) { const e = byAddr.get(p.address) || { address: p.address, zat: 0n, accounts: [] }; e.zat += p.zat; e.accounts.push(p.account); byAddr.set(p.address, e); }
  const outs = [...byAddr.values()], txs = [];
  for (let i = 0; i < outs.length; i += MAX_OUTPUTS_PER_TX) txs.push({ outputs: outs.slice(i, i + MAX_OUTPUTS_PER_TX) });
  for (const tx of txs) { // fee estimate shared equally by the tx's payees; signer recomputes exactly
    tx.estFee = zip317Fee(Math.max(1, Math.ceil(tx.outputs.length / 10)), tx.outputs.length + 1);
    const per = tx.estFee / BigInt(tx.outputs.length) + 1n;
    for (const o of tx.outputs) o.payZat = o.zat - per;
  }
  return { slot, txs, rolled };
}
