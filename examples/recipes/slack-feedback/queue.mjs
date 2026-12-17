import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
export function nextIncoming(dir) {
  return readdirSync(dir)
    .filter((name) => /^[a-f0-9]{64}\.json$/.test(name))
    .map((name) => {
      const path = join(dir, name);
      return { path, ...JSON.parse(readFileSync(path, "utf8")) };
    })
    .sort(
      (a, b) =>
        Number(a.normalized.source.createdAt) - Number(b.normalized.source.createdAt) ||
        a.normalized.source.messageId.localeCompare(b.normalized.source.messageId),
    )[0];
}
