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
  // Only literal, adjacent pairs in the current instruction can introduce labels.
  if (
    !/(绑定|关联|对应保存|记住)/u.test(text) ||
    /(?:别|不要|不用|不必|无需|取消|禁止|不要再|不想).{0,8}(绑定|关联|记住|保存)/u.test(text)
  )
    throw Error("explicit_binding_required");
  db.exec("CREATE TABLE IF NOT EXISTS invitation_labels(code TEXT PRIMARY KEY,school TEXT NOT NULL);BEGIN IMMEDIATE");
  try {
    const labels = schoolLabels(db, configured);
    const add = db.prepare("INSERT INTO invitation_labels(code,school) VALUES(?,?)");
    for (const [code, school] of Object.entries(pairs)) {
      if (!/^[A-Z0-9]{4,64}$/.test(code) || !/^[\p{Script=Han}A-Za-z0-9·（）-]{2,48}$/u.test(school))
        throw Error("invalid_school_binding");
      if (labels[code] !== undefined) {
        if (labels[code] !== school) throw Error("school_label_conflict");
        continue;
      }
      const match = new RegExp(
        "(?<![A-Za-z0-9])" +
          code +
          "(?:[ \\t]+|[ \\t]*(?:是|对应|[:：|＝=]|->)[ \\t]*)" +
          school +
          "(?=$|[\\s，,。；;！!、|])",
        "iu",
      );
      if (!match.test(text)) throw Error("school_pair_not_in_message");
      add.run(code, school);
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
