// Fee tiers (basis points). Every fee goes ONLY to the two fee wallets, split 3.5 : 2.5.
export const FEE_WALLETS = [
  { address: "t1ZPRkBqgtkdizNfrJtx9vTJzeYQYWL4qy6", weight: 35 },
  { address: "t1WahpVc8AYWiWq2mcCqcxKtVRMZDR2MkNF", weight: 25 },
];
export const OWNER_EMAIL = "d_swartz@roguetrading.io";
export const TIER_BPS = { owner: 0, admin: 100, managed: 600, client: 100 }; // custom = from invite link
export const MAX_FEE_BPS = 2000;
export function defaultFeeBps(role, email) {
  if (email && email.toLowerCase() === OWNER_EMAIL) return 0;
  return TIER_BPS[role] ?? TIER_BPS.client;
}
export function feeFor(grossZat, feeBps) {
  const g = BigInt(grossZat), fee = (g * BigInt(feeBps)) / 10000n;
  return { fee, net: g - fee };
}
// Split an amount across fee wallets by weight; remainder zatoshis go to the first wallet.
export function splitFee(totalZat, wallets = FEE_WALLETS) {
  const t = BigInt(totalZat), W = BigInt(wallets.reduce((a, w) => a + w.weight, 0));
  const parts = wallets.map(w => ({ address: w.address, zat: (t * BigInt(w.weight)) / W }));
  parts[0].zat += t - parts.reduce((a, p) => a + p.zat, 0n);
  return parts;
}
