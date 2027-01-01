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
export async function collectNotifications(path) {
  const cfg = privateFile(path);
  if (!cfg.outbound) return;
  authorize(cfg, "raw");
  jobRight({ file: cfg.file, job: "wecom" }, "wecom", "notify");
  const source = privateFile(cfg.recipientAI);
  if (source.access.file !== cfg.file || source.access.route !== "private" || !source.rawProductionData)
    throw Error("invalid_review_source");
  const db = store(cfg.db);
  try {
    return await observeDeliveries(db, (request) => queryProductionData(source.operationsStats, request));
  } finally {
    db.close();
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
    let reading = false;
    const update = async () => {
      if (reading) return;
      reading = true;
      try {
        await collectNotifications(path);
      } catch {
        console.error("review_notifications_deferred");
      } finally {
        reading = false;
      }
    };
    const timer = setInterval(update, 30000);
    void update();
    let stop = false;
    process.on("SIGTERM", () => {
      stop = true;
    });
    let last = 0;
    while (!stop) {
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
      if (!stop) await wait(2500);
    }
    clearInterval(timer);
  } else throw Error("expected_once_or_serve");
}
