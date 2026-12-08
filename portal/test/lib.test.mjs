import test from "node:test"; import assert from "node:assert/strict";
import { validateTAddress } from "../src/taddr.mjs";
import { splitFee, defaultFeeBps, FEE_WALLETS } from "../src/fees.mjs";
import { creditBlock } from "../src/pplns.mjs";
import { planPayout, zip317Fee, runSlotET } from "../src/payout.mjs";
test("t-address validation", () => {
  for (const w of FEE_WALLETS) assert.equal(validateTAddress(w.address).ok, true);
  assert.equal(validateTAddress("t1WahpVc8AYWiWq2mcCqcxKtVRMZDR2MkNG").ok, false);
  assert.equal(validateTAddress("u1qqqq").ok, false);
  assert.equal(validateTAddress("zs1xyz").ok, false);
});
test("fee tiers", () => {
  assert.equal(defaultFeeBps("managed"), 600); assert.equal(defaultFeeBps("client"), 100);
  assert.equal(defaultFeeBps("admin"), 100); assert.equal(defaultFeeBps("admin", "D_Swartz@roguetrading.io"), 0);
});
test("fee split 3.5:2.5 sums exactly", () => {
  const s = splitFee(1000003n); assert.equal(s[0].zat + s[1].zat, 1000003n);
  assert.equal(splitFee(600n)[0].zat, 350n); assert.equal(splitFee(600n)[1].zat, 250n);
});
test("PPLNS credits with per-account fees, every zatoshi accounted", () => {
  const shares = [{ miner: "managed1", difficulty: 50 }, { miner: "client1", difficulty: 30 }, { miner: "owner", difficulty: 20 }, { miner: "old", difficulty: 1000 }];
  const accts = new Map([["managed1", { feeBps: 600 }], ["client1", { feeBps: 100 }], ["owner", { feeBps: 0 }]]);
  const r = creditBlock(156250000n, shares, 50, accts, 2); // window = 100 -> excludes "old"
  const by = Object.fromEntries(r.credits.map(c => [c.miner, c]));
  assert.equal(by.old, undefined);
  assert.equal(by.managed1.gross, 78125000n); assert.equal(by.managed1.fee, 4687500n);
  assert.equal(by.client1.fee, 468750n); assert.equal(by.owner.fee, 0n);
  const net = r.credits.reduce((s, c) => s + c.net, 0n);
  assert.equal(net + r.feeTotal, 156250000n);
  assert.equal(r.feeSplit[0].zat + r.feeSplit[1].zat, r.feeTotal);
});
test("payout plan: daily vs twice, roll-over, batching", () => {
  const bals = [{ account: "a", address: "t1ZPRkBqgtkdizNfrJtx9vTJzeYQYWL4qy6", zat: 1000000n, frequency: "daily" },
    { account: "b", address: "t1WahpVc8AYWiWq2mcCqcxKtVRMZDR2MkNF", zat: 2000000n, frequency: "twice" },
    { account: "dust", address: "t1WahpVc8AYWiWq2mcCqcxKtVRMZDR2MkNF", zat: 4000n, frequency: "twice" },
    { account: "nowallet", address: null, zat: 9000000n, frequency: "daily" }];
  const mid = planPayout(bals, [], "midday");
  assert.deepEqual(mid.txs.flatMap(t => t.outputs.flatMap(o => o.accounts)), ["b"]);
  const night = planPayout(bals, [{ address: FEE_WALLETS[0].address, zat: 70000n }], "midnight");
  assert.equal(night.txs.length, 1);
  assert.ok(night.rolled.find(r => r.account === "dust")); assert.ok(night.rolled.find(r => r.account === "nowallet"));
  assert.equal(zip317Fee(1, 3), 15000n); assert.equal(zip317Fee(1, 1), 10000n);
  assert.equal(runSlotET(new Date("2026-12-09T05:00:00Z")), "midnight"); assert.equal(runSlotET(new Date("2026-12-09T17:00:00Z")), "midday");
});
