import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
export function seal(key, seq, value) {
  const iv = randomBytes(12),
    enc = createCipheriv("aes-256-gcm", key, iv);
  enc.setAAD(Buffer.from("fleet/1/" + seq));
  const data = Buffer.concat([enc.update(gzipSync(JSON.stringify(value))), enc.final()]);
  return Buffer.concat([iv, enc.getAuthTag(), data]);
}
export function unseal(key, seq, data) {
  const dec = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
  dec.setAAD(Buffer.from("fleet/1/" + seq));
  dec.setAuthTag(data.subarray(12, 28));
  return JSON.parse(
    gunzipSync(Buffer.concat([dec.update(data.subarray(28)), dec.final()]), { maxOutputLength: 128 * 1024 * 1024 }),
  );
}
import { createHash, hkdfSync } from "node:crypto";
import { readFileSync, existsSync, writeFileSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { capture, restore, readDb } from "./replica.mjs";
import { position } from "./facts.mjs";
import { atomic } from "./release.mjs";
const hash = (data) => createHash("sha256").update(data).digest("hex");

export function transport(c, session) {
  return async function exchange(op, index, epoch, data) {
    const r = await fetch(new URL("/journal", c.url), {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(14000),
      headers: {
        authorization: "Bearer " + c.secret,
        "x-host": c.node,
        "x-log": op,
        "x-session": session,
        "x-epoch": String(epoch),
        "x-index": String(index),
        ...(data ? { "x-id": hash(data) } : {}),
      },
      body: data,
    });
    if (!r.ok) throw Error("log_" + r.status);
    if (op === "read") return Buffer.from(await r.arrayBuffer());
    if ((await r.json()).seq !== index + 1) throw Error("log_order");
  };
}

export function createJournal(c, session, grant, exchange = transport(c, session)) {
  const key = Buffer.from(
    hkdfSync("sha256", readFileSync(join(dirname(c.db), "master.key")), "autoloop", "journal-v1", 32),
  );
  const offset = join(c.base, "offset.json"),
    pending = join(c.base, "outbox.bin");
  let state = existsSync(offset)
    ? JSON.parse(readFileSync(offset))
    : { index: 0, seq: readDb(join(c.base, "seed.db"), position), manifest: {} };
  const cache = new Map();
  function advance(frame) {
    const next = { index: state.index + 1, seq: frame.log.after + frame.log.rows.length, manifest: frame.manifest };
    atomic(offset, next);
    state = next;
  }
  function load(data) {
    const frame = unseal(key, state.index + 1, data);
    if (frame.log.after !== state.seq) throw Error("sequence_gap");
    if (frame.removed) {
      frame.manifest = { ...state.manifest, ...frame.manifest };
      for (const k of frame.removed) delete frame.manifest[k];
    }
    return frame;
  }
  function forget() {
    rmSync(pending, { force: true });
  }
  async function receive(tip) {
    if (tip < state.index) throw Error("journal_regression");
    while (state.index < tip) {
      const data = await exchange("read", state.index + 1, 0);
      const frame = load(data);
      if (!existsSync(pending) || !readFileSync(pending).subarray(8).equals(data)) restore(c, frame, state.manifest);
      advance(frame);
      forget();
      cache.clear();
    }
  }
  async function post(data) {
    const frame = load(data);
    const epoch = grant();
    if (!epoch) throw Error("fenced");
    await exchange("append", state.index, epoch, data);
    advance(frame);
    forget();
  }
  async function persist() {
    if (!grant()) throw Error("fenced");
    if (existsSync(pending)) {
      const p = readFileSync(pending);
      if (Number(p.readBigUInt64LE(0)) === state.index) await post(p.subarray(8));
      else forget();
    }
    for (;;) {
      const frame = await capture(c, state.seq, state.manifest, cache);
      if (
        !frame.log.rows.length &&
        Object.keys(frame.blobs).length === 0 &&
        Object.keys(frame.manifest).length === Object.keys(state.manifest).length &&
        state.index
      )
        break;
      const changed = Object.fromEntries(Object.keys(frame.blobs).map((k) => [k, frame.manifest[k]]));
      const removed = Object.keys(state.manifest).filter((k) => !frame.manifest[k]);
      const data = seal(key, state.index + 1, { ...frame, manifest: changed, removed }),
        prefix = Buffer.alloc(8);
      if (data.length > 12 * 1024 * 1024) throw Error("oversize_batch");
      prefix.writeBigUInt64LE(BigInt(state.index));
      writeFileSync(pending + ".tmp", Buffer.concat([prefix, data]), { mode: 0o600, flush: true });
      renameSync(pending + ".tmp", pending);
      await post(data);
      if (!frame.log.more) break;
    }
    if (!grant()) throw Error("fenced");
  }
  let chain = Promise.resolve(),
    waiting;
  function enqueue(fn) {
    const r = chain.then(fn);
    chain = r.catch(() => {});
    return r;
  }
  // Coalesce only callers that arrived before capture started.
  function flush() {
    if (!waiting)
      waiting = enqueue(() => {
        waiting = undefined;
        return persist();
      });
    return waiting;
  }
  return {
    cursor: () => state.index,
    position: () => state.seq,
    flush,
    settle: () => chain,
    catchUp: (tip) => enqueue(() => receive(tip)),
  };
}
