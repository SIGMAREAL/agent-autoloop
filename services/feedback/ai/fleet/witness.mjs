// One SQLite Durable Object serializes elections. It never receives jobs, credentials or user data.
export const ttl = 60000;
const sha = (x) => /^[0-9a-f]{40}$/.test(x);
export function step(last, r, now) {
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
  if (s.expires <= now) s.owner = null;
  s.peers[node] = { running, ready, at: now, epoch };
  if (!s.owner && running === s.release && epoch === s.epoch && !r.failed && !r.observe) {
    if (s.last !== node || s.epoch === 0) s.epoch++;
    s.owner = s.last = node;
    s.session = session;
  }
  if (s.owner === node && s.session === session && s.release === running) {
    s.expires = now + ttl;
    const stop = () => {
      s.owner = null;
      s.expires = now;
      s.drain = false;
    };
    if (r.failed) {
      if (s.previous && now < s.probation) {
        s.rejected = s.release;
        s.release = s.previous;
        s.previous = null;
      }
      stop();
    } else {
      s.drain = Boolean(
        ready !== running &&
        ready !== s.rejected &&
        peer?.ready === ready &&
        peer.epoch === s.epoch &&
        now - peer.at < ttl,
      );
      if (s.drain && r.drained) {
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
  constructor(ctx) {
    this.ctx = ctx;
  }
  async fetch(req) {
    const input = await req.json();
    return this.ctx.blockConcurrencyWhile(async () => {
      const db = this.ctx.storage;
      let state;
      try {
        state = step(await db.get("state"), input, Date.now());
      } catch {
        return new Response(null, { status: 400 });
      }
      await db.put("state", state);
      return Response.json(state);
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
    new URL(req.url).pathname !== "/lease"
  )
    return new Response(null, { status: 403 });
  if (Number(req.headers.get("content-length") ?? Infinity) > 1024) return new Response(null, { status: 413 });
  const data = await req.json().catch(() => null);
  if (!data || data.node !== node) return new Response(null, { status: 400 });
  return env.ELECTION.get(env.ELECTION.idFromName("fleet")).fetch("https://internal/", {
    method: "POST",
    body: JSON.stringify(data),
  });
}
export default { fetch: handler };
