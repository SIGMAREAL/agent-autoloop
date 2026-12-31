// A cold history scan on the dispatch thread can stall every heartbeat and reply.
import { Worker, parentPort, workerData } from "node:worker_threads";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { join } from "node:path";
import { View } from "../kernel/evolve.ts";
import { storageOf } from "./storage.ts";
import { blocked, cardView, configuration, unrouted } from "../kernel/query.ts";
import { HOME } from "./home.ts";
import { stateOf } from "./state.ts";

function snapshot(now: number, before?: number) {
  const db = new DatabaseSync(join(HOME, "hub.db"), { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout=5000; BEGIN");
    const row = db.prepare("SELECT seq,next,format FROM projection_meta WHERE id=1").get();
    if (!row) throw Error("还没有可用的状态快照");
    const view = new View(db, Number(row.seq), JSON.parse(String(row.next)), String(row.format));
    return {
      seq: view.seq,
      storage: storageOf(join(HOME, "hub.db")),
      ...stateOf(now, before, configuration(view), {
        all: <T>(sql: string, params: SQLInputValue[] = []) =>
          db
            .prepare(sql)
            .all(...params)
            .map((r) => ({ ...r }) as T),
        // The owner response has no signed card links. Never load the signing secret here.
        view: (card) => cardView(card, { secret: "", publicUrl: "" }),
        blocked: () => blocked(view),
        unrouted: () => unrouted(view),
      }),
    };
  } finally {
    db.close();
  }
}

if (parentPort && workerData?.readStatus) parentPort.postMessage(snapshot(workerData.now, workerData.before));

export function readStatus(now: number, before?: number, signal?: AbortSignal) {
  return new Promise<ReturnType<typeof snapshot>>((resolve, reject) => {
    signal?.throwIfAborted();
    const worker = new Worker(new URL(import.meta.url), { workerData: { readStatus: true, now, before } });
    const stop = () => {
      void worker.terminate();
    };
    signal?.addEventListener("abort", stop, { once: true });
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", () => {
      signal?.removeEventListener("abort", stop);
      reject(signal?.reason ?? Error("状态读取提前结束"));
    });
  });
}
