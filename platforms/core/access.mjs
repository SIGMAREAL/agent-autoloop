import { createHash, randomBytes } from "node:crypto";
export const hash = (v) => createHash("sha256").update(v).digest("hex");
export const token = () => randomBytes(32).toString("hex");
export function deny(status = 403) {
  throw Object.assign(Error("access_denied"), { status });
}
