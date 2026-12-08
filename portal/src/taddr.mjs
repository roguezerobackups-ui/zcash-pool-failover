// Transparent Zcash address validation (t1 = P2PKH, t3 = P2SH), base58check with double SHA-256.
import { createHash } from "node:crypto";
const ALPHA = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const PREFIX = { "1cb8": "t1", "1cbd": "t3" }; // mainnet
function b58decode(s) {
  let n = 0n;
  for (const ch of s) { const i = ALPHA.indexOf(ch); if (i < 0) return null; n = n * 58n + BigInt(i); }
  let hex = n.toString(16); if (hex.length % 2) hex = "0" + hex;
  let lead = 0; for (const ch of s) { if (ch === "1") lead++; else break; }
  return Buffer.concat([Buffer.alloc(lead), Buffer.from(hex, "hex")]);
}
export function validateTAddress(addr) {
  if (typeof addr !== "string") return { ok: false, reason: "missing" };
  addr = addr.trim();
  if (!/^t[13][1-9A-HJ-NP-Za-km-z]{33}$/.test(addr)) return { ok: false, reason: "Only transparent t1/t3 mainnet addresses are supported" };
  const raw = b58decode(addr);
  if (!raw || raw.length !== 26) return { ok: false, reason: "bad length" };
  const body = raw.subarray(0, 22), chk = raw.subarray(22);
  const h = createHash("sha256").update(createHash("sha256").update(body).digest()).digest();
  if (!h.subarray(0, 4).equals(chk)) return { ok: false, reason: "checksum mismatch" };
  const type = PREFIX[body.subarray(0, 2).toString("hex")];
  if (!type || type !== addr.slice(0, 2)) return { ok: false, reason: "not a mainnet transparent address" };
  return { ok: true, address: addr, type };
}
