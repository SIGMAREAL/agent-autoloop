import { readFileSync, lstatSync } from "node:fs";
import { listen, destinationKey } from "./relay.mjs";

process.umask(0o077);
const path = process.argv[2];
const info = lstatSync(path);
if (!info.isFile() || info.mode & 0o077) throw Error("private_config_required");
let config;
try {
  config = JSON.parse(readFileSync(path, "utf8"));
} catch {
  throw Error("invalid_private_config");
}
if (process.argv[3] === "--destination-key") {
  console.log(destinationKey(config));
} else {
  let relay;
  try {
    relay = await listen(
      config,
      "/run/petwins-notifications/notify.sock",
      "/var/lib/petwins-notifications/receipts.sqlite",
    );
  } catch {
    throw Error("notification_start_failed");
  }
  console.log("notifications_ready");
  process.once("SIGTERM", () => relay.close());
  process.once("SIGINT", () => relay.close());
}
