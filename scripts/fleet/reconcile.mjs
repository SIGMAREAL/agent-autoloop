// Repair a late result via the authenticated result door, never edit the projection or rerun the action.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, basename, join } from "node:path";
import { credential, digest } from "../../kernel/credentials.ts";
import { hubClient } from "../../protocol/client.ts";
import { readDb } from "./replica.mjs";
export function verifiedReceipt(row, old) {
  if (!old || old.state !== "done" || row.state !== "unknown" || !row.issued || row.issued !== old.last_issued)
    return null;
  if (
    ["id", "agent", "claimed_at", "created_at", "rule", "rules_version", "grp", "lane"].some((k) => row[k] !== old[k])
  )
    return null;
  const body = { outcome: "done", summary: old.summary };
  return digest(JSON.stringify(body)) === old.last_result ? body : null;
}
export async function reconcile(c, grant) {
  const dir = dirname(c.db),
    prefix = basename(c.db) + ".retired-";
  const archives = readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && /^\d+$/.test(f.slice(prefix.length)))
    .sort()
    .reverse();
  if (!archives.length) return 0;
  const unknown = readDb(c.db, (db) =>
    db
      .prepare(
        "SELECT data FROM projections WHERE collection='runs' AND json_extract(data,'$.state')='unknown' LIMIT 100",
      )
      .all(),
  );
  if (!unknown.length) return 0;
  const env = { secret: readFileSync(join(dir, "master.key"), "utf8").trim() };
  const url = JSON.parse(readFileSync(join(dir, "config.json"))).url;
  if (!/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(url)) throw Error("require_local_hub");
  const hub = hubClient(url, "");
  let count = 0;
  for (const { data } of unknown) {
    const row = JSON.parse(data);
    for (const file of archives) {
      const result = readDb(join(dir, file), (db) => {
        const prior = db.prepare("SELECT data FROM projections WHERE collection='runs' AND key=?").get(String(row.id));
        return verifiedReceipt(row, prior && JSON.parse(prior.data));
      });
      if (!result) continue;
      if (!grant()) return count;
      await hub.result(row.id, credential(env, "run", row.id, row.issued), result);
      count++;
      break;
    }
  }
  return count;
}
