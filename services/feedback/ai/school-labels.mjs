import { queryProductionData } from "./production-data.mjs";
// These names belong to one group's private inbox, never to a production invitation.
export function schoolLabels(db, configured = {}) {
  const labels = { ...configured };
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='invitation_labels'").get()) {
    for (const { code, school } of db.prepare("SELECT code,school FROM invitation_labels ORDER BY rowid").all())
      labels[code] ??= school;
  }
  return labels;
}

export function saveSchools(db, configured, text, pairs) {
  explicitBinding(text);
  db.exec("CREATE TABLE IF NOT EXISTS invitation_labels(code TEXT PRIMARY KEY,school TEXT NOT NULL);BEGIN IMMEDIATE");
  try {
    const labels = schoolLabels(db, configured);
    const add = db.prepare("INSERT INTO invitation_labels(code,school) VALUES(?,?)");
    for (const [code, school] of Object.entries(pairs)) {
      validatePair(code, school, text);
      if (labels[code] !== undefined) {
        if (labels[code] !== school) throw Error("school_label_conflict");
        continue;
      }
      add.run(code, school);
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

function explicitBinding(text) {
  // Only literal, adjacent pairs in the current instruction can introduce labels.
  const instruction = text.replace(/^\s*@_user_\d+\s*/u, "").trim();
  const explicit =
    /(?:^|[\n，,。；;！!：:])\s*(?:请|麻烦)?(?:你|帮我|帮忙|给我)?(?:按照这个|按这个|一一)?(?:绑定|关联|记住)(?:一下)?(?=学校|邀请码|下面|以下|这些|这个|[\s，,。；;！!：:]|$)/u;
  if (
    !explicit.test(instruction) ||
    /(?:别|不|无需|取消|禁止|解除|拒绝|查询|查看|是否|能否).{0,8}(?:绑定|关联|记住)|[吗么？?]/u.test(instruction)
  )
    throw Error("explicit_binding_required");
}
function validatePair(code, school, text) {
  if (!/^[A-Z0-9]{4,64}$/.test(code) || !/^[\p{Script=Han}A-Za-z0-9·（）-]{2,48}$/u.test(school))
    throw Error("invalid_school_binding");
  const match = new RegExp(
    "(?<![A-Za-z0-9])" +
      code +
      "(?:[ \\t]+|[ \\t]*(?:是|对应|[:：|＝=]|->)[ \\t]*)" +
      school +
      "(?=$|[\\s，,。；;！!、|])",
    "iu",
  );
  if (!match.test(text)) throw Error("school_pair_not_in_message");
}
// A generic writer must meet the same checks as this projection's original write path.
export function labelBinding(config, query = queryProductionData) {
  const table = config?.labelTable;
  if (!table) return;
  return {
    ...table,
    rights: ["statistics", "detail", "labels"],
    maxRows: 50,
    async validate({ rows, columns }, event) {
      explicitBinding(event.message.text);
      if (columns && JSON.stringify(columns) !== JSON.stringify(table.columns)) throw Error("schema_conflict");
      const codes = new Set();
      for (const { values, quote } of rows) {
        if (values.length !== 2 || codes.has(values[0])) throw Error("invalid_school_binding");
        const [code, label] = values;
        validatePair(code, label, quote);
        codes.add(code);
      }
      if (codes.size > 50) throw Error("invitation_code_limit");
      const sql =
        "SELECT code FROM public.petwins_invitation_codes WHERE code IN (" +
        [...codes].map((k) => "'" + k + "'").join(",") +
        ")";
      const result = await query(config, { sql, limit: 50 }, AbortSignal.timeout(30000));
      if (!result.complete || ![...codes].every((k) => result.rows.some((row) => row.code === k)))
        throw Error("invitation_not_found");
    },
  };
}
