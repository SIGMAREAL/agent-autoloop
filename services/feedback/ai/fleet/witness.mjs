// A single SQLite object orders leases and opaque, encrypted log records.
import { logStore, authorized } from "./log.mjs";
export const ttl = 60000;
const sha = (x) => /^[0-9a-f]{40}$/.test(x);
export function step(last, r, now, tip = r.cursor, bootstrap) {
  const { node, session, running, ready, epoch } = r;
  if (
    !["book", "mini"].includes(node) ||
    !sha(running) ||
    !sha(ready) ||
    !/^[a-z0-9-]{32,40}$/.test(session) ||
    !Number.isSafeInteger(epoch)
  )
    throw Error("invalid heartbeat");
  const s = structuredClone(last ?? { epoch: 0, owner: null, release: running, peers: {}, expires: 0 });
  const other = node === "book" ? "mini" : "book";
  const peer = s.peers[other];
  if (s.expires <= now) {
    s.owner = null;
    s.drain = false;
    delete s.target;
  }
  s.peers[node] = { running, ready, at: now, epoch, cursor: r.cursor };
  if (!s.owner && running === s.release && epoch === s.epoch && !r.failed && !r.observe) {
    if (s.last !== node || s.epoch === 0) s.epoch++;
    s.owner = s.last = node;
    s.acquired = now;
    s.session = session;
  }
  if (s.owner === node && s.session === session && s.release === running) {
    s.acquired ??= now;
    s.expires = now + ttl;
    const stop = () => {
      s.owner = null;
      s.expires = now;
      s.drain = false;
      delete s.target;
    };
    if (r.failed) {
      if (s.previous && now < s.probation) {
        s.rejected = s.release;
        s.release = s.previous;
        s.previous = null;
      }
      stop();
    } else {
      // A drain receipt belongs to one live lease and one exact revision.
      const confirmed = s.drain && s.target === ready && r.drained === true;
      const paired = peer?.ready === ready && peer.epoch === s.epoch && now - peer.at < ttl;
      const absent = now - (peer?.at ?? s.acquired) >= 2 * ttl;
      // The first upgrade from a legacy publisher is pinned by the operator.
      const forward = r.forwardFrom === running || (r.forwardFrom === undefined && bootstrap === ready);
      const solo = absent && forward && Number.isSafeInteger(tip) && tip > 0 && r.cursor === tip;
      s.drain = Boolean(
        (!r.drained || confirmed) &&
        !(s.previous && now < s.probation) &&
        !r.observe &&
        ready !== running &&
        ready !== s.rejected &&
        ready !== s.previous &&
        (paired || solo),
      );
      if (s.drain) s.target = ready;
      else delete s.target;
      if (s.drain && confirmed && r.cursor === tip) {
        s.previous = s.release;
        s.release = ready;
        s.probation = now + 180000;
        stop();
      }
    }
  }
  return s;
}
export class Election {
  constructor(ctx, env) {
    this.bootstrap = env?.FLEET_BOOTSTRAP;
    this.ctx = ctx;
  }
  async fetch(req) {
    const write = req.headers.get("x-log");
    const input = write ? null : await req.json();
    const data = write === "append" ? await req.arrayBuffer() : null;
    return this.ctx.blockConcurrencyWhile(async () => {
      const db = this.ctx.storage;
      const old = await db.get("state");
      const queue = (this.queue ??= logStore(db.sql));
      const tip = queue.tip();
      if (write) {
        const index = Number(req.headers.get("x-index"));
        if (!Number.isSafeInteger(index) || index < 0) return new Response(null, { status: 400 });
        if (write === "read") {
          if (index < 1 || index > tip) return new Response(null, { status: 404 });
          return new Response(queue.read(index));
        }
        if (
          !authorized(
            old,
            req.headers.get("x-host"),
            req.headers.get("x-session"),
            Number(req.headers.get("x-epoch")),
            Date.now(),
          )
        )
          return new Response(null, { status: 409 });
        const id = req.headers.get("x-id");
        if (!data?.byteLength || !/^[a-f0-9]{64}$/.test(id)) return new Response(null, { status: 400 });
        try {
          const seq = db.transactionSync(() => queue.append(index, id, data));
          return Response.json({ seq });
        } catch {
          return new Response(null, { status: 409 });
        }
      }
      let state;
      try {
        if (
          input.cursor !== undefined &&
          (!Number.isSafeInteger(input.cursor) || input.cursor < 0 || input.cursor > tip)
        )
          throw Error("invalid_cursor");
        // A legacy controller must learn the release before it can present a cursor.
        // It cannot vote, update the peer watermark or obtain a lease here.
        if (tip && input.cursor === undefined) {
          if (old?.release && input.running !== old.release && sha(input.running))
            return Response.json({ release: old.release });
          return new Response(null, { status: 409 });
        }
        if (tip && input.cursor < tip && !(old?.owner === input.node && old.session === input.session))
          input.observe = true;
        if (!tip && input.cursor === 0 && old?.last && old.last !== input.node) input.observe = true;
        if (tip && input.cursor === tip && old) input.epoch = old.epoch;
        state = step(old, input, Date.now(), tip, this.bootstrap);
      } catch {
        return new Response(null, { status: 400 });
      }
      await db.put("state", state);
      const both = Math.min(state.peers.book?.cursor ?? 0, state.peers.mini?.cursor ?? 0);
      if (both > 1 && both > (this.cleaned ?? 0)) {
        db.transactionSync(() => queue.trim(both));
        this.cleaned = both;
      }
      return Response.json({ ...state, tip });
    });
  }
}
export async function handler(req, env) {
  const node = req.headers.get("x-host"),
    secret = node === "book" ? env.BOOK_KEY : node === "mini" ? env.MINI_KEY : null;
  if (
    !secret ||
    req.method !== "POST" ||
    req.headers.get("authorization") !== "Bearer " + secret ||
    !["/lease", "/journal"].includes(new URL(req.url).pathname)
  )
    return new Response(null, { status: 403 });
  if (new URL(req.url).pathname === "/journal") {
    const op = req.headers.get("x-log");
    if (!["read", "append"].includes(op) || Number(req.headers.get("content-length") ?? 0) > 12 * 1024 * 1024)
      return new Response(null, { status: 400 });
    const headers = new Headers();
    for (const name of ["x-log", "x-host", "x-session", "x-epoch", "x-index", "x-id"])
      if (req.headers.has(name)) headers.set(name, req.headers.get(name));
    return env.ELECTION.get(env.ELECTION.idFromName("fleet")).fetch("https://internal/journal", {
      method: "POST",
      headers,
      body: req.body,
    });
  }
  if (Number(req.headers.get("content-length") ?? Infinity) > 1024) return new Response(null, { status: 413 });
  const data = await req.json().catch(() => null);
  if (!data || data.node !== node) return new Response(null, { status: 400 });
  return env.ELECTION.get(env.ELECTION.idFromName("fleet")).fetch("https://internal/", {
    method: "POST",
    body: JSON.stringify(data),
  });
}
export default { fetch: handler };
