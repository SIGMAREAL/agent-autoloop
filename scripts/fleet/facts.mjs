import { createHash } from "node:crypto";
import { openView, commit } from "../../kernel/store.ts";
const anchor = (db, n) =>
  n === 0
    ? "0"
    : createHash("sha256")
        .update(db.prepare("SELECT fact FROM facts WHERE seq=?").get(n)?.fact ?? "missing")
        .digest("hex");
export const position = (db) => Number(db.prepare("SELECT coalesce(max(seq),0) AS n FROM facts").get().n);
export function delta(db, after) {
  const rows = db
    .prepare("SELECT fact FROM facts WHERE seq>? ORDER BY seq LIMIT 2000")
    .all(after)
    .map((x) => JSON.parse(x.fact));
  return { after, anchor: anchor(db, after), rows, more: position(db) > after + rows.length };
}
export function apply(db, chunk) {
  const { after, anchor: base, rows } = chunk;
  if (position(db) !== after || base !== anchor(db, after) || rows.some((r, i) => r.seq !== after + i + 1))
    throw Error("divergent_log");
  const fmt = db.prepare("SELECT format FROM projection_meta WHERE id=1").get()?.format;
  if (!fmt) throw Error("missing_projection");
  if (rows.length) commit(db, openView(db, fmt), () => rows);
}
