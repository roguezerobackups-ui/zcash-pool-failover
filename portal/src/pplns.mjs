// PPLNS: last N share-difficulty units (N = factor * network difficulty) before the block.
// Each account gets reward * its fraction of the window, minus its own locked fee tier.
import { feeFor, splitFee } from "./fees.mjs";
export function pplnsWindow(sharesNewestFirst, networkDifficulty, factor = 2) {
  const target = networkDifficulty * factor;
  const scores = new Map(); let acc = 0;
  for (const s of sharesNewestFirst) {
    if (acc >= target) break;
    const take = Math.min(s.difficulty, target - acc);
    scores.set(s.miner, (scores.get(s.miner) || 0) + take); acc += take;
  }
  return { scores, total: acc };
}
// accounts: Map name -> { feeBps }. Shares from unknown/deleted accounts go 100% to fee wallets.
export function creditBlock(rewardZat, sharesNewestFirst, networkDifficulty, accounts, factor = 2) {
  const reward = BigInt(rewardZat);
  const { scores, total } = pplnsWindow(sharesNewestFirst, networkDifficulty, factor);
  const credits = []; let feeTotal = 0n, assigned = 0n;
  if (total > 0) for (const [miner, score] of [...scores.entries()].sort((a, b) => b[1] - a[1])) {
    const gross = (reward * BigInt(Math.round((score / total) * 1e9))) / 1000000000n;
    assigned += gross;
    const acct = accounts.get(miner);
    const { fee, net } = feeFor(gross, acct ? acct.feeBps : 10000);
    feeTotal += fee;
    credits.push({ miner, score, gross, fee, net });
  }
  feeTotal += reward - assigned; // rounding dust -> fee wallets; every zatoshi accounted for
  return { credits, feeTotal, feeSplit: splitFee(feeTotal), windowTotal: total };
}
