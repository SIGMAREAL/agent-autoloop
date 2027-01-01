// Only the lease holder appends. Ciphertext is opaque; a batch and all its chunks are one SQLite transaction.
export function logStore(sql) {
  const run = (q, ...args) => Array.from(sql.exec(q, ...args));
  run("CREATE TABLE IF NOT EXISTS queue(seq INTEGER PRIMARY KEY, batch TEXT NOT NULL, payload BLOB NOT NULL)");
  run(
    "CREATE TABLE IF NOT EXISTS overflow(seq INTEGER, part INTEGER, payload BLOB NOT NULL, PRIMARY KEY(seq,part)) WITHOUT ROWID",
  );
  const tip = () => run("SELECT coalesce(max(seq),0) AS n FROM queue")[0].n;
  return {
    tip,
    append(after, id, data) {
      const latest = tip();
      if (latest !== after) {
        if (latest === after + 1 && run("SELECT batch FROM queue WHERE seq=?", latest)[0]?.batch === id) return latest;
        throw Error("stale_cursor");
      }
      const piece = 800000;
      run("INSERT INTO queue VALUES(?,?,?)", after + 1, id, data.slice(0, piece));
      for (let i = piece; i < data.byteLength; i += piece)
        run("INSERT INTO overflow VALUES(?,?,?)", after + 1, i, data.slice(i, i + piece));
      return after + 1;
    },
    read(seq) {
      const first = run("SELECT payload FROM queue WHERE seq=?", seq)[0];
      if (!first) throw Error("missing_frame");
      const chunks = [first, ...run("SELECT payload FROM overflow WHERE seq=? ORDER BY part", seq)];
      if (chunks.length === 1) return first.payload;
      const result = new Uint8Array(chunks.reduce((s, x) => s + x.payload.byteLength, 0));
      let i = 0;
      for (const x of chunks) {
        result.set(new Uint8Array(x.payload), i);
        i += x.payload.byteLength;
      }
      return result;
    },
    trim(both) {
      if (both <= 1) return;
      run("DELETE FROM overflow WHERE seq<?", both);
      run("DELETE FROM queue WHERE seq<?", both);
    },
  };
}
export function authorized(state, node, session, epoch, now) {
  return !!state && state.owner === node && state.session === session && state.epoch === epoch && state.expires > now;
}
