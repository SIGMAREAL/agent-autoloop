import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { Avatars } from "./avatars.mjs";
import { LiveReplies, destination, memberSubject } from "./live.mjs";
import { run } from "./cli.mjs";

type Card = {
  id: number;
  version: number;
  ref: string | null;
  kind: string;
  state: string;
  title: string;
  text: string;
  rule?: string;
  result?: string | null;
};
type Context = {
  options: Record<string, unknown>;
  signal: AbortSignal;
  log(line: string): void;
  hub: {
    nextCard(wait: number): Promise<{ card: Card | null }>;
    delivered(id: number, version: number, ref: string | null): Promise<unknown>;
    failed(id: number, version: number, error: string): Promise<unknown>;
  };
};

export async function renderReply(
  card: Card,
  rule: string,
  stateDir?: string,
  image?: (url: string) => Promise<string | null>,
  form?: import("./ui.mjs").FormOptions,
) {
  if (card.rule !== rule || card.kind !== "notice" || !["open", "closed"].includes(card.state))
    throw new Error("reply_fyi_required");
  const { renderA2ui, loadView } = await import("./ui.mjs");
  const view = card.text.startsWith("a2ui:")
    ? loadView(stateDir, card.text)
    : {
        title: card.title,
        messages: [
          {
            version: "1.0",
            createSurface: {
              surfaceId: "reply",
              catalogId: "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
              components: [
                { id: "root", component: "Column", children: ["answer"] },
                { id: "answer", component: "Text", text: { "@path": "/answer" } },
              ],
              dataModel: {
                answer:
                  card.state === "closed" && card.result
                    ? `处理结果：${card.result}\n\n原通知：${card.text}`
                    : card.text,
              },
            },
          },
        ],
      };
  const payload = await renderA2ui(view, { image, form });
  return {
    ...payload,
    config: { ...payload.config, update_multi: true },
    header: { ...payload.header, template: card.state === "open" ? "orange" : card.result ? "green" : "turquoise" },
  };
}

function settings(file: string, subject?: string) {
  const config = JSON.parse(readFileSync(file, "utf8"));
  const c = config.cardNotifications;
  if (subject) {
    if (!config.members || !config.progress || !/^[a-f0-9]{64}$/.test(subject)) throw Error("invalid_member_reply");
    config.stateDir = join(config.stateDir, subject);
    config.allowedConversations = [subject];
    c.relayConfig = join(config.stateDir, "relay.json");
  }
  if (!c?.enabled || typeof config.rule !== "string" || !/^[\w-]+$/.test(c.profile || ""))
    throw new Error("reply_config_required");
  const relay = JSON.parse(readFileSync(c.relayConfig, "utf8"));
  const target = destination(relay);
  if (
    subject &&
    (target[0] !== "--user-id" || target[1] === config.members.owner || relay.appId !== config.members.appId)
  )
    throw Error("invalid_member_destination");
  if (c.viewRules !== undefined) {
    if (
      !Array.isArray(c.viewRules) ||
      !c.viewRules.length ||
      c.viewRules.some((r: unknown) => typeof r !== "string" || !r) ||
      config.progress ||
      target[0] !== "--chat-id" ||
      config.allowedConversations?.length !== 1 ||
      createHash("sha256").update(target[1]).digest("hex") !== config.allowedConversations[0]
    )
      throw Error("invalid_view_binding");
  }
  const command = c.command ?? [c.program];
  if (!Array.isArray(command) || !command.length || command.some((p) => typeof p !== "string" || !p))
    throw new Error("reply_command_required");
  return {
    rule: config.rule,
    stateDir: config.stateDir,
    scope: relay.appId || c.profile,
    target,
    config,
    profile: c.profile,
    command: command as string[],
  };
}

export function binding(file: string, signal: AbortSignal, progress: boolean, subject?: string) {
  const readSettings = () => settings(file, subject);
  const initial = progress ? readSettings() : null;
  const active = () => {
    const c = readSettings();
    if (
      initial &&
      (initial.target[1] !== c.target[1] ||
        initial.scope !== c.scope ||
        initial.profile !== c.profile ||
        initial.stateDir !== c.stateDir ||
        initial.rule !== c.rule)
    )
      throw Error("reply_binding_changed");
    return c;
  };
  const publish = async (payload: unknown, ref: string | null, key: string) => {
    const c = active();
    const content = JSON.stringify(payload);
    if (ref) {
      if (!/^om_[\w-]+$/.test(ref)) throw Error("reply_message_ref_required");
      const patched = JSON.parse(
        await run(
          c.command,
          [
            "im",
            "messages",
            "patch",
            "--profile",
            c.profile,
            "--as",
            "bot",
            "--message-id",
            ref,
            "--data",
            "-",
            "--json",
          ],
          JSON.stringify({ content }),
          signal,
          15000,
        ),
      );
      if (patched.ok !== true || patched.identity !== "bot") throw Error("reply_update_unconfirmed");
      return ref;
    }
    const result = JSON.parse(
      await run(
        c.command,
        [
          "im",
          "+messages-send",
          "--profile",
          c.profile,
          "--as",
          "bot",
          ...c.target,
          "--msg-type",
          "interactive",
          "--content",
          "-",
          "--idempotency-key",
          key,
          "--json",
        ],
        content,
        signal,
        15000,
      ),
    );
    const id = result.data?.message_id;
    if (result.ok !== true || result.identity !== "bot" || typeof id !== "string" || !/^om_[\w-]+$/.test(id))
      throw Error("reply_send_unconfirmed");
    return id;
  };
  const live = initial ? new LiveReplies(initial.config, initial.target[1]) : null;
  return { live, active, publish };
}

// Each DM has its own immutable Feishu destination, A2UI artifacts, and progress cursor.
export default async function replies({ hub, options, signal, log }: Context) {
  const file = String(options.config);
  const root = JSON.parse(readFileSync(file, "utf8"));
  const db = root.members ? new DatabaseSync(root.progress.hubDb, { readOnly: true }) : null;
  const bindings = new Map<string, ReturnType<typeof binding>>();
  function get(subject?: string) {
    const key = subject ?? "";
    let b = bindings.get(key);
    if (!b) {
      b = binding(file, signal, Boolean(root.progress), subject);
      bindings.set(key, b);
    }
    return b;
  }
  if (!db) get();
  async function progress() {
    if (db)
      for (const id of readdirSync(root.stateDir)) {
        if (/^[a-f0-9]{64}$/.test(id) && !bindings.has(id) && existsSync(join(root.stateDir, id, "relay.json"))) {
          try {
            get(id);
          } catch {
            log("invalid member progress binding");
          }
        }
      }
    await Promise.all(
      [...bindings.values()].map(({ live, publish }) =>
        live?.tick(publish).catch(() => log("progress update unavailable")),
      ),
    );
  }
  let busy = false,
    current = Promise.resolve();
  const timer = root.progress
    ? setInterval(() => {
        if (busy) return;
        busy = true;
        current = progress()
          .catch(() => log("progress unavailable"))
          .finally(() => {
            busy = false;
          });
      }, 650)
    : null;
  try {
    while (!signal.aborted) {
      const { card } = await hub.nextCard(50);
      if (!card) continue;
      await current;
      busy = true;
      try {
        const subject = db ? memberSubject(db, card.id, root.rule, root.members.source) : undefined;
        const { active, live, publish } = get(subject);
        const c = active();
        let rule = c.rule;
        const viewRules = c.config.cardNotifications.viewRules;
        if (viewRules) {
          if (!card.rule || !viewRules.includes(card.rule) || card.kind !== "notice")
            throw Error("unapproved_view_rule");
          // Acknowledge operational notices locally. Only completed, stored views can leave this channel.
          if (card.state !== "closed" || card.result || !card.text.startsWith("a2ui:")) {
            log("filtered non-view notice " + card.id);
            await hub.delivered(card.id, card.version, null);
            continue;
          }
          rule = card.rule;
        }
        if (card.ref && !card.result) {
          await hub.delivered(card.id, card.version, card.ref);
          continue;
        }
        const avatars = new Avatars({ ...c, signal, log });
        const payload = await renderReply(card, rule, c.stateDir, (url) => avatars.resolve(url));
        const key = "feedback-reply-" + card.id;
        let placeholder = null;
        if (!card.ref && live) {
          try {
            placeholder = live.claim(card.id);
          } catch {
            log("progress lookup unavailable");
          }
        }
        let ref;
        try {
          ref = await publish(payload, card.ref || placeholder, key);
        } catch (error) {
          if (!placeholder || signal.aborted) throw error;
          ref = await publish(payload, null, key);
        }
        if (!card.ref && card.result) await publish(payload, ref, key);
        await hub.delivered(card.id, card.version, ref);
      } catch (error) {
        const message = String(error).slice(-500);
        log(`reply card ${card.id}: ${message}`);
        await hub.failed(card.id, card.version, message);
      } finally {
        busy = false;
      }
    }
  } finally {
    if (timer) clearInterval(timer);
    await current;
    for (const b of bindings.values()) b.live?.close();
    db?.close();
  }
}
