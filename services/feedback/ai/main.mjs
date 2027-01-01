import { listenDecisions } from "./bug-events.mjs";
import { readFileSync, statSync } from "node:fs";
import { Inbox, createIngress, reconcileRouting } from "./intake.mjs";
import { MemberInboxes } from "./members.mjs";
import { acquireLock } from "../../../platforms/core/lock.mjs";
import { permissions, driver, bindConfig } from "../../../platforms/core/policy.mjs";
import { consumer } from "./consumer.mjs";
process.umask(0o077);
const path = process.argv[process.argv.indexOf("--config") + 1];
if (!path || statSync(path).mode & 0o077) throw new Error("private_ai_config_required");
const config = bindConfig(JSON.parse(readFileSync(path, "utf8")));
const route = permissions(config);
const port = await driver(route.eventType);
if (!route.path) throw Error("invalid_ingress");
const hub = new URL(config.hubUrl);
if (
  hub.protocol !== "http:" ||
  hub.hostname !== "127.0.0.1" ||
  !config.sourceToken ||
  !config.token ||
  !Number.isSafeInteger(config.port) ||
  config.port < 1024 ||
  config.port > 65535
)
  throw new Error("invalid_ai_config");
if (process.argv.includes("--reconcile-routing") || process.argv.includes("--retry-rejected-cards")) {
  if (config.members) throw Error("member_maintenance_requires_single_inbox");
  const inbox = new Inbox(config.stateDir, config.allowedConversations, route.eventType);
  try {
    console.log(
      JSON.stringify(
        process.argv.includes("--retry-rejected-cards")
          ? { retried: inbox.retryRejectedCards() }
          : await reconcileRouting(inbox, config),
      ),
    );
  } finally {
    inbox.close();
  }
  process.exit(0);
}
const release = acquireLock(config.stateDir);
const members = config.members ? new MemberInboxes(config) : null;
const inbox = members || new Inbox(config.stateDir, config.allowedConversations, route.eventType);
if (!members) inbox.recoverCards();
function bind(entry) {
  return consumer(entry, port.cards(entry.config));
}
const single = members ? null : bind({ inbox, config });
const stopDecisions = config.bugGovernance?.changeRule ? listenDecisions(inbox, config) : undefined;
const confirmations = config.bugGovernance?.confirmation
  ? (await import("./bug-confirm.mjs")).confirmationConsumer(inbox, config, path, port.binding)
  : null;
const control =
  config.access?.direct && config.viewStore
    ? (await import("./controls.mjs")).callbackHandler(config, path)
    : undefined;
const revision = config.development?.delivery
  ? (await import("node:child_process"))
      .execFileSync("git", ["rev-parse", "HEAD"], { cwd: import.meta.dirname, encoding: "utf8", timeout: 5000 })
      .trim()
  : undefined;
const server = createIngress({
  inbox,
  revision,
  config,
  control,
  token: config.token,
  respond: confirmations?.respond,
});
let confirmBusy = false,
  nextConfirmation = 0;
const confirmTimer =
  confirmations &&
  setInterval(async () => {
    if (confirmBusy || Date.now() < nextConfirmation) return;
    confirmBusy = true;
    try {
      await confirmations.tick();
    } catch {
      console.log(JSON.stringify({ status: "confirmation_retry" }));
      nextConfirmation = Date.now() + 15000;
    } finally {
      confirmBusy = false;
    }
  }, 750);
server.requestTimeout = 30_000;
server.headersTimeout = 10_000;
server.listen(config.port, "127.0.0.1", () => console.log(JSON.stringify({ status: "ai_ingress_started" })));
let working = false;
const orders =
  config.development?.repository && !config.development.delivery ? await import("./work-orders.mjs") : null;
const jobTimer = orders
  ? setInterval(async () => {
      if (working) return;
      working = true;
      try {
        await orders.advance(config);
      } catch {
        console.error("work_queue_unavailable");
      } finally {
        working = false;
      }
    }, 30000)
  : undefined;
let busy = false;
const timer = setInterval(async () => {
  if (busy) return;
  busy = true;
  try {
    if (single) await single();
    else
      await Promise.all(
        [...members.entries.values()].map(async (entry) => {
          entry.tick ??= bind(entry);
          await entry.tick();
        }),
      );
  } catch {
    console.log(JSON.stringify({ status: "consumer_unavailable" }));
  } finally {
    busy = false;
  }
}, 220);
async function stop() {
  clearInterval(timer);
  clearInterval(jobTimer);
  clearInterval(confirmTimer);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await control?.drain();
  while (busy || confirmBusy || working) await new Promise((resolve) => setTimeout(resolve, 50));
  await stopDecisions?.();
  inbox.close();
  release();
  process.exit(0);
}
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
