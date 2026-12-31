import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
function run(program, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      stdio: ["pipe", "pipe", "pipe"],
      signal: AbortSignal.timeout(60_000),
    });
    let stdout = "",
      stderr = "";
    child.stdout.on("data", (p) => {
      stdout += p;
      if (stdout.length > 1024 * 1024) child.kill();
    });
    child.stderr.on("data", (p) => {
      stderr += p;
      if (stderr.length > 1024 * 1024) child.kill();
    });
    child.once("error", () => reject(new Error("card_send_unknown")));
    child.once("close", (exitCode) => resolve({ exitCode, stdout, stderr }));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

export function createCardSender({ program, profile, chatIds, directUser, viewStore }, execute = run) {
  if (directUser) {
    if (!/^ou_[a-zA-Z0-9_]+$/.test(directUser) || !Array.isArray(chatIds) || chatIds.length)
      throw Error("invalid_card_config");
    chatIds = [directUser];
  }
  if (!program || !/^[\w-]+$/.test(profile || "") || !Array.isArray(chatIds) || !chatIds.length)
    throw new Error("invalid_card_config");
  const destinations = new Map(chatIds.map((id) => [createHash("sha256").update(id).digest("hex"), id]));
  const target = (conversationId) => {
    const chatId = destinations.get(conversationId);
    if (!chatId) throw new Error("unauthorized_conversation");
    return chatId;
  };
  const send = async ({ conversationId, payload, key }) => {
    const chatId = target(conversationId);
    const result = await execute(
      program,
      [
        "im",
        "+messages-send",
        "--profile",
        profile,
        "--as",
        "bot",
        directUser ? "--user-id" : "--chat-id",
        chatId,
        "--msg-type",
        "interactive",
        "--content",
        "-",
        "--idempotency-key",
        key,
        "--json",
      ],
      payload,
    );
    let data;
    for (const value of [result.stdout, result.stderr]) {
      const start = value.indexOf("{");
      if (start < 0) continue;
      try {
        data = JSON.parse(value.slice(start));
        break;
      } catch {
        /* Retain an unknown outcome. */
      }
    }
    if (
      result.exitCode === 0 &&
      data?.ok === true &&
      data.identity === "bot" &&
      /^om_[\w-]+$/.test(data.data?.message_id || "")
    )
      return data.data.message_id;
    const definitelyNotSent = ["authorization", "validation"].includes(data?.error?.type);
    throw Object.assign(new Error(definitelyNotSent ? "card_rejected" : "card_send_unknown"), { definitelyNotSent });
  };
  if (viewStore)
    send.pageFor = (conversationId) => ({
      dir: viewStore,
      ...(directUser ? { user: target(conversationId) } : { chat: target(conversationId) }),
    });
  return send;
}
