import { readFileSync, statSync } from "node:fs";
import { driver, permissions, bindConfig } from "../../platforms/core/policy.mjs";
import { acquireLock } from "../../platforms/core/lock.mjs";
import { consumer } from "./ai/consumer.mjs";
import { Inbox, admit } from "./ai/intake.mjs";
process.umask(0o077);
const path = process.argv[process.argv.indexOf("--config") + 1];
if (!path || statSync(path).mode & 0o077) throw Error("private_ai_config_required");
const config = bindConfig(JSON.parse(readFileSync(path, "utf8")));
const route = permissions(config);
const port = await driver(route.eventType);
if (!port.connect) throw Error("invalid_socket");
const release = acquireLock(config.stateDir);
const inbox = new Inbox(config.stateDir, config.allowedConversations, route.eventType);
inbox.recoverCards();
const connection = await port.connect(config, {
  known(id) {
    try {
      inbox.get(id);
      return true;
    } catch (e) {
      if (e.message !== "unknown_feedback") throw e;
      return false;
    }
  },
  accept: (msg) => admit(config, inbox, msg),
});
const work = consumer({ config, inbox }, connection);
let busy = false,
  stopping = false;
const timer = setInterval(async () => {
  if (busy) return;
  busy = true;
  try {
    await connection.receive();
    await work();
  } catch {
    console.log(JSON.stringify({ status: "intake_pending" }));
  } finally {
    busy = false;
  }
}, 1000);
async function stop() {
  if (stopping) return;
  stopping = true;
  clearInterval(timer);
  await connection.stop();
  while (busy) await new Promise((r) => setTimeout(r, 50));
  inbox.close();
  release();
  process.exit(0);
}
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
