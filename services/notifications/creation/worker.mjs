import { createHash } from "node:crypto";
import { creationView } from "./view.mjs";

export async function publish(row, send, save, snapshot = creationView(row)) {
  const card = { ...snapshot, key: row.id };
  const ref = await send({ ...card, ref: row.ref });
  if (!ref || (row.ref && row.ref !== ref)) throw Error("missing_receipt");
  // A deduplicated POST can return the earlier receipt without applying a newer status.
  if (!row.ref && row.attempted) {
    await save(ref);
    if ((await send({ ...card, ref })) !== ref) throw Error("missing_update");
  }
  return ref;
}

async function drain(db, send) {
  for (;;) {
    const {
      rows: [row],
    } = await db.query("SELECT * FROM creation_push.cards ORDER BY delay,id LIMIT 1");
    if (!row) return;
    if (Number(row.delay) > 0) return Number(row.delay);
    const write = (sql, ...values) =>
      db.query("UPDATE creation_push.queue SET " + sql + " WHERE id=$1", [row.id, ...values]);
    if (!row.ref && row.expired) {
      await write("held=true");
      console.error("unconfirmed_send_held");
      continue;
    }
    const snapshot = creationView(row);
    const fingerprint = createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
    if (
      row.ref &&
      (row.rendered === fingerprint || (!row.rendered && row.delivered === row.status && !row.first_drag))
    ) {
      await write("acknowledged=$2", row.revision);
      continue;
    }
    if (!row.ref && !row.attempted) await write("attempted=now()");
    let ref;
    try {
      ref = await publish(row, send, (value) => write("ref=$2", value), snapshot);
    } catch (error) {
      // A failure before the send request cannot have created a card.
      if (error.beforeSend && !row.attempted && !row.ref) await write("attempted=null");
      await write("retry_at=now()+interval '30 seconds'");
      console.error("creation_delivery_retry");
      continue;
    }
    // A concurrent change increments revision. Never acknowledge it with the previous response.
    await write(
      "acknowledged=$2,ref=$3,delivered=$4,attempted=null,rendered=$5",
      row.revision,
      ref,
      row.status,
      fingerprint,
    );
    console.log(JSON.stringify({ action: row.ref ? "updated" : "sent", status: row.status }));
  }
}

export async function listen(db, pin, send) {
  const result = await db.query("SELECT pin,pg_try_advisory_lock(604724172) AS owner FROM creation_push.binding");
  if (result.rowCount !== 1 || result.rows[0].pin !== pin || !result.rows[0].owner) throw Error("invalid_owner");
  let busy = false,
    again = false,
    timer,
    closed = false;
  async function wake() {
    if (closed) return;
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    clearTimeout(timer);
    try {
      do {
        again = false;
        const delay = await drain(db, send);
        if (delay && !again && !closed) timer = setTimeout(wake, delay);
      } while (again && !closed);
    } catch (error) {
      if (!closed) db.emit("error", error);
    } finally {
      busy = false;
    }
  }
  db.on("end", () => {
    closed = true;
    clearTimeout(timer);
  });
  db.on("notification", wake);
  await db.query("LISTEN petwins_creation_changed");
  await wake();
}
