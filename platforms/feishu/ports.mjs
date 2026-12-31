import { readFileSync, statSync } from "node:fs";
import { run } from "./cli.mjs";
import { renderA2ui } from "./ui.mjs";
import { Avatars } from "./avatars.mjs";
import { createCardSender } from "./sender.mjs";
export { binding, renderReply } from "./channel.ts";
export { Documents } from "./documents.mjs";
export { sheetDrive } from "./sheet-drive.mjs";
export { historyClient, lookupSender } from "./history.mjs";
export { renderA2ui as render };
export function room(data) {
  return { owner: data.owner_id, name: data.name, external: data.external, type: data.chat_type };
}
export async function target(program, g) {
  const read = async (args) =>
    JSON.parse(await run([program], [...args, "--profile", g.profile, "--as", "bot"], "", undefined, 20000));
  const app = await read(["whoami"]);
  const chat = await read(["im", "chats", "get", "--params", JSON.stringify({ chat_id: g.target })]);
  return { app: app.appId, chat: room(chat.data) };
}
export function cards(config) {
  let sendCard, renderView;
  if (config.cardNotifications?.enabled && !config.cardNotifications.viewRules) {
    const relayPath = config.cardNotifications.relayConfig;
    if (!relayPath || statSync(relayPath).mode & 0o077) throw new Error("private_relay_config_required");
    const relay = JSON.parse(readFileSync(relayPath, "utf8"));
    sendCard = createCardSender({
      program: config.cardNotifications.program,
      profile: config.cardNotifications.profile,
      chatIds: relay.chatIds,
      directUser: relay.directUser,
      viewStore: config.viewStore,
    });
    renderView = (view, { page }) => {
      const avatars = new Avatars({
        stateDir: config.stateDir,
        profile: config.cardNotifications.profile,
        scope: relay.appId || config.cardNotifications.profile,
        command: [config.cardNotifications.program],
        signal: AbortSignal.timeout(45_000),
        log: (detail) => console.log(JSON.stringify({ status: "issue_avatar_unavailable", detail })),
      });
      return renderA2ui(view, {
        page,
        image: (url) => avatars.resolve(url),
      });
    };
  }
  return { sendCard, renderView };
}
export async function start(business) {
  return (await import("./receiver/src/main.mjs")).start(business);
}
