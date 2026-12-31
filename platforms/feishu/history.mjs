import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
const execute = promisify(execFile);

import { Attachments } from "./attachments.mjs";
export function historyClient({ program, profile }) {
  async function run(args, cwd, timeout = 60000) {
    const { stdout } = await execute(program, [...args, "--as", "bot", "--profile", profile, "--json"], {
      cwd,
      timeout,
      maxBuffer: 8 * 1024 * 1024,
    });
    const result = JSON.parse(stdout);
    if (!result.data || result.ok === false) throw Error("history_unavailable");
    return result.data;
  }
  const api = (suffix, params, timeout) =>
    run(["api", "GET", "/open-apis/im/v1/messages" + suffix, "--params", JSON.stringify(params)], undefined, timeout);
  return {
    attachments(inbox, current) {
      return new Attachments(inbox, current, this);
    },
    get: async (id, timeout) => (await api("/" + id, {}, timeout)).items[0],
    list: (chat, params) =>
      api("", {
        container_id_type: "chat",
        container_id: chat,
        sort_type: "ByCreateTimeDesc",
        page_size: 50,
        ...params,
      }),
    async download(item, limit = 100000000) {
      const dir = await mkdtemp(join(tmpdir(), "asset-"));
      try {
        await run(
          [
            "im",
            "+messages-resources-download",
            "--message-id",
            item.message_id,
            "--file-key",
            item.key,
            "--type",
            item.kind,
            "--output",
            "original.bin",
          ],
          dir,
          180000,
        );
        const file = join(dir, "original.bin");
        const info = await stat(file);
        if (!info.size || info.size > limit) throw Error("asset_size_out_of_range");
        return await readFile(file);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}
export function lookupSender(app, messageId, conversationId) {
  try {
    const j = JSON.parse(
      execFileSync(
        app.program,
        ["api", "GET", "/open-apis/im/v1/messages/" + messageId, "--as", "bot", "--profile", app.profile],
        { encoding: "utf8", timeout: 15000, stdio: ["ignore", "pipe", "ignore"] },
      ),
    );
    const m = j.data?.items?.[0];
    if (
      m?.message_id !== messageId ||
      m.sender?.sender_type !== "user" ||
      !m.sender.id ||
      createHash("sha256").update(m.chat_id).digest("hex") !== conversationId
    )
      return null;
    return m.sender.id;
  } catch {
    return null;
  }
}
