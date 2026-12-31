// No arguments, responses, or message text are retained here.
export function beginActivity(db, ids, tool) {
  const start = Date.now();
  db.exec("BEGIN IMMEDIATE");
  try {
    const legacy = db
      .prepare("pragma table_info(feedback_activity)")
      .all()
      .some((c) => c.name === "id" && c.pk);
    if (legacy) db.exec("ALTER TABLE feedback_activity RENAME TO activity_legacy");
    db.exec(`CREATE TABLE IF NOT EXISTS feedback_activity(id TEXT,tool TEXT,started INTEGER,result TEXT,elapsed INTEGER);
    CREATE INDEX IF NOT EXISTS activity_id ON feedback_activity(id);`);
    if (legacy)
      db.exec(
        "INSERT INTO feedback_activity SELECT id,tool,unixepoch()*1000,'legacy',null FROM activity_legacy; DROP TABLE activity_legacy",
      );
    const add = db.prepare("INSERT INTO feedback_activity VALUES(?,?,?,'running',null)");
    const rows = ids.map((id) => add.run(id, tool, start).lastInsertRowid);
    db.prepare("DELETE FROM feedback_activity WHERE started<?").run(start - 30 * 86400000);
    db.exec("COMMIT");
    return (result) => {
      const update = db.prepare("UPDATE feedback_activity SET result=?,elapsed=? WHERE rowid=? AND started=?");
      for (const row of rows) update.run(result, Math.max(0, Date.now() - start), row, start);
    };
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
