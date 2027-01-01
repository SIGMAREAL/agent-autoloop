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

// Only text has a route out of this port. It never supplies attachment or command capabilities.
export function groupEvidence(inbox, directory, cfg) {
  let token;
  async function read(suffix, params = {}) {
    if (!token) {
      const auth = await directory.feishu("https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ app_id: cfg.appId, app_secret: cfg.appSecret }),
      });
      if (!auth.tenant_access_token) throw Error("history_unavailable");
      token = auth.tenant_access_token;
    }
    const r = await directory.feishu(
      "https://open.feishu.cn/open-apis/im/v1/messages" + suffix + "?" + new URLSearchParams(params),
      { headers: { Authorization: "Bearer " + token } },
    );
    if (r.code !== 0 || !r.data) throw Error("history_unavailable");
    return r.data;
  }
  const client = {
    async get(id) {
      return (await read("/" + encodeURIComponent(id))).items[0];
    },
    list: (chat, { page_token, ...args }) =>
      read("", {
        container_id_type: "chat",
        container_id: chat,
        sort_type: "ByCreateTimeDesc",
        page_size: 50,
        ...args,
        ...(page_token ? { page_token } : {}),
      }),
  };
  const hash = (v) => createHash("sha256").update(v).digest("hex");
  function record(m, chat) {
    if (
      !m ||
      m.deleted ||
      m.chat_id !== chat ||
      m.sender?.sender_type !== "user" ||
      !/^ou_\w+$/.test(m.sender.id) ||
      !/^om_[\w-]+$/.test(m.message_id) ||
      !Number.isSafeInteger(+m.create_time) ||
      +m.create_time <= 0
    )
      return;
    let body;
    try {
      body = JSON.parse(m.body?.content);
    } catch {
      return;
    }
    const text =
      m.msg_type === "text"
        ? body?.text
        : m.msg_type === "post"
          ? body?.content?.map((r) => r.map((x) => (x.tag === "text" ? x.text : " ")).join("")).join("\n")
          : null;
    if (typeof text !== "string" || !text.trim()) return;
    return {
      chat,
      id: hash(m.message_id),
      message: m.message_id,
      at: +m.create_time,
      sender: hash(m.sender.id),
      text: text.slice(0, 5000),
    };
  }
  const anchor = async (e) => new Attachments(inbox, () => [e.id], client).anchor(e.id);
  return {
    async member(e, g) {
      const m = await anchor(e);
      if (hash(m.sender.id) !== e.actor.actor || !cfg.chats.includes(g.chat)) return false;
      return directory.members(cfg)(g.chat, m.sender.id);
    },
    async current(e, g) {
      return record(await anchor(e), g.chat);
    },
    async refresh(row) {
      return record(await client.get(row.message), row.chat);
    },
    async search(g, { from, to, query = "", offset = 0 }) {
      const until = to ? Date.parse(to) : Date.now() + 1000;
      const since = from ? Date.parse(from) : until - 7 * 86400000;
      if (!Number.isFinite(until - since) || since >= until || until - since > 90 * 86400000)
        throw Error("invalid_dates");
      const people = await directory.directory({ ...cfg, chats: [g.chat] });
      const names = new Map(people.members.map((p) => [hash(p.id), p.name]));
      const items = [],
        seen = new Set();
      let page_token;
      for (let i = 0; i < offset + 6; i++) {
        const page = await client.list(g.chat, {
          start_time: String(Math.floor(since / 1000)),
          end_time: String(Math.ceil(until / 1000)),
          page_token,
        });
        if (i >= offset)
          for (const m of page.items || []) {
            const r = record(m, g.chat);
            if (
              !r ||
              r.at < since ||
              r.at >= until ||
              seen.has(r.id) ||
              !r.text.toLowerCase().includes(query.toLowerCase())
            )
              continue;
            seen.add(r.id);
            items.push({ ...r, author: names.get(r.sender) });
          }
        if (!page.has_more) return { items, directory: [...names] };
        if (!page.page_token) throw Error("history_unavailable");
        page_token = page.page_token;
      }
      return { items, directory: [...names], ...(offset >= 60 ? { narrowWindow: true } : { next: offset + 6 }) };
    },
  };
}
