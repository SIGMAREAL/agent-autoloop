import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { deliver, run } from "./cli.mjs";
import { destination } from "./live.mjs";
import { renderA2ui } from "./ui.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");
export function readRelay(path) {
  if (!path || statSync(path).mode & 0o077) throw Error("private_relay_config_required");
  return JSON.parse(readFileSync(path, "utf8"));
}

export function privateNotices(config, pin, relay = readRelay(config.cardNotifications?.relayConfig), execute = run) {
  const { program, profile, enabled } = config.cardNotifications;
  const target = destination(relay);
  const allowed = config.allowedConversations;
  if (
    enabled !== true ||
    !program ||
    !profile ||
    !relay.appId ||
    target[0] !== "--user-id" ||
    !Array.isArray(allowed) ||
    allowed.length !== 1 ||
    allowed[0] !== hash(target[1]) ||
    pin !== hash(relay.appId + "\0" + target[1])
  )
    throw Error("invalid_private_binding");
  const command = [program];
  return async ({ view, tone, key, ref }) => {
    const card = await renderA2ui(view, { tone, update: true });
    card.config.enable_forward = false;
    const bot = JSON.parse(
      await execute(command, ["whoami", "--profile", profile, "--as", "bot"], "", undefined, 20000),
    );
    if (bot.appId !== relay.appId) throw Error("invalid_private_bot");
    return deliver({ command, profile, target, key, ref, content: JSON.stringify(card), execute, timeout: 20000 });
  };
}
