import { scryptSync, randomBytes, timingSafeEqual, createHash } from "node:crypto";
export const sha256 = s => createHash("sha256").update(s).digest("hex");
export const token = (n = 32) => randomBytes(n).toString("base64url");
export function hashPassword(pw) {
  const salt = randomBytes(16); const h = scryptSync(pw, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return "scrypt$" + salt.toString("hex") + "$" + h.toString("hex");
}
export function verifyPassword(pw, stored) {
  if (!stored || !stored.startsWith("scrypt$")) return false;
  const [, salt, hex] = stored.split("$");
  const h = scryptSync(pw, Buffer.from(salt, "hex"), 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return timingSafeEqual(h, Buffer.from(hex, "hex"));
}
export function passwordProblem(pw) { return typeof pw !== "string" || pw.length < 12 ? "Password must be at least 12 characters" : null; }
export const ACCOUNT_RE = /^[a-z0-9][a-z0-9_-]{2,31}$/;
export const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
// simple fixed-window limiter
const hits = new Map();
export function limited(key, max = 10, windowMs = 15 * 60 * 1000) {
  const now = Date.now(); const e = hits.get(key);
  if (!e || now - e.t > windowMs) { hits.set(key, { t: now, n: 1 }); return false; }
  e.n++; return e.n > max;
}
