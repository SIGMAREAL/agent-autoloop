import { jobFile } from "../../../platforms/core/rbac.mjs";
import pg from "pg";
import { readFileSync, statSync } from "node:fs";
import { listen } from "./worker.mjs";
import { output } from "../../../platforms/core/policy.mjs";

function stop() {
  console.error("creation_listener_stopped");
  process.exit(1);
}
async function main() {
  const file = process.argv[2];
  if (statSync(file).mode & 0o077) throw Error("private_config_required");
  const { database, recipient, pin } = JSON.parse(readFileSync(file, "utf8"));
  const adapter = await output(recipient);
  jobFile(file, "creation", "notify");
  const post = adapter.privateNotices(recipient, pin);
  const send = (card) => {
    jobFile(file, "creation", "notify");
    return post(card);
  };
  const db = new pg.Client({
    ...database,
    user: "petwins_creation_delivery",
    application_name: "creation-private",
    connectionTimeoutMillis: 10000,
    query_timeout: 20000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10000,
  });
  db.on("error", stop);
  db.on("end", stop);
  await db.connect();
  await listen(db, pin, send);
  console.log("creation_listener_ready");
}
main().catch(stop);
