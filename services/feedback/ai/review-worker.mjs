import { observeDeliveries } from "./review-deliveries.mjs";
import { queryProductionData } from "./production-data.mjs";
import { jobRight } from "../../../platforms/core/rbac.mjs";
import { realpathSync, readdirSync } from "node:fs";
// Private sidecar. One inference at a time; transport and user replies do not wait for it.
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { privateFile, authorize, authorized, ingest } from "./review-source.mjs";
import { judge } from "./realtime.mjs";
import { evaluate } from "./review-model.mjs";
import { store, follow, repo } from "./review.mjs";
import { ghRequest } from "./github.mjs";
function approvedReader(path) {
  const cfg = privateFile(path);
  if (!cfg.outbound) return;
  authorize(cfg, "raw");
  jobRight({ file: cfg.file, job: "wecom" }, "wecom", "notify");
  const source = privateFile(cfg.recipientAI);
  if (source.access.file !== cfg.file || source.access.route !== "private" || !source.rawProductionData)
    throw Error("invalid_review_source");
  return { cfg, config: source.operationsStats };
}
export async function collectNotifications(path) {
  const reader = approvedReader(path);
  if (!reader) return;
  const { cfg, config } = reader;
  const db = store(cfg.db);
  try {
    return await observeDeliveries(db, (request) => queryProductionData(config, request));
  } finally {
    db.close();
  }
}
async function watch(path, signal, notify) {
  let delay = 1000;
  while (!signal.aborted) {
    try {
      const reader = approvedReader(path);
      if (!reader) return;
      const { listenerClient, subscribe } = await import("../../notifications/wecom-listener.mjs");
      let initial = true;
      await subscribe(
        listenerClient(reader.config),
        async () => {
          const rows = await collectNotifications(path);
          if (rows === undefined) throw Error("notification_disabled");
          console.log(JSON.stringify({ wecom: initial ? "listening" : "commit", at: new Date().toISOString() }));
          initial = false;
          delay = 1000;
          notify();
        },
        signal,
      );
    } catch {
      if (!signal.aborted) {
        console.error("review_notifications_deferred");
        await wait(delay, undefined, { signal }).catch(() => {});
        delay = Math.min(60000, delay * 2);
      }
    }
  }
}
async function catalog(api) {
  const result = await api("GET", "search/issues", {
    q: "repo:" + repo + " is:issue",
    per_page: "100",
    sort: "updated",
  });
  if (!Array.isArray(result.items) || result.incomplete_results) throw Error("review_catalog_unavailable");
  return result.items
    .filter((i) => !i.pull_request)
    .map(({ number, title, body }) => ({ number, title, summary: body?.slice(0, 360) }));
}
export async function cycle(path, { once = false } = {}) {
  const cfg = privateFile(path);
  authorize(cfg);
  const db = store(cfg.db);
  const api = (...args) => {
    authorize(privateFile(path), "issues");
    return ghRequest(...args);
  };
  try {
    const collected = ingest(cfg, db);
    let existing;
    const count = await judge(
      db,
      async (ctx) => {
        const answer = await evaluate(cfg, ctx, (existing ??= await catalog(api)));
        ingest(privateFile(path), db);
        return answer;
      },
      { limit: once ? 30 : 4, ready: Date.now(), authorized: (e) => authorized(privateFile(path), e) },
    );
    ingest(privateFile(path), db);
    await follow(db, api, { dirtyOnly: true });
    if (collected || count || once) console.log(JSON.stringify({ collected, reviewed: count }));
    return count;
  } finally {
    db.close();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.umask(0o077);
  const [path, cmd] = process.argv.slice(2);
  if (cmd === "once") {
    await collectNotifications(path);
    await cycle(path, { once: true });
  } else if (cmd === "serve") {
    const shutdown = new AbortController();
    let last = 0;
    process.once("SIGTERM", () => shutdown.abort());
    process.once("SIGINT", () => shutdown.abort());
    const watcher = watch(path, shutdown.signal, () => {
      last = 0;
    });
    while (!shutdown.signal.aborted) {
      if (Date.now() - last < 30000 && !readdirSync(privateFile(path).feed).some((n) => n.endsWith(".json"))) {
        await wait(3000);
        continue;
      }
      last = Date.now();
      try {
        if (await cycle(path)) last = 0;
      } catch {
        console.error("private_review_cycle_deferred");
        await wait(30000);
      }
      if (!shutdown.signal.aborted) await wait(2500);
    }
    await watcher;
  } else throw Error("expected_once_or_serve");
}
