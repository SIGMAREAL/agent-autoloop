import { readFileSync } from "node:fs";
import { Avatars } from "./avatars.mjs";
import { LiveReplies, destination } from "./live.mjs";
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
  const payload = await renderA2ui(view, { image });
  return {
    ...payload,
    config: { ...payload.config, update_multi: true },
    header: { ...payload.header, template: card.state === "open" ? "orange" : card.result ? "green" : "turquoise" },
  };
}

function settings(file: string) {
  const config = JSON.parse(readFileSync(file, "utf8"));
  const c = config.cardNotifications;
  if (!c?.enabled || typeof config.rule !== "string" || !/^[\w-]+$/.test(c.profile || ""))
    throw new Error("reply_config_required");
  const relay = JSON.parse(readFileSync(c.relayConfig, "utf8"));
  const target = destination(relay);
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

// Only output is added here. The existing SDK listener still owns incoming human messages.
export default async function replies({ hub, options, signal, log }: Context) {
  const readSettings = () => settings(String(options.config));
  const initial = JSON.parse(readFileSync(String(options.config), "utf8")).progress ? readSettings() : null;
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
  let busy = false,
    current = Promise.resolve();
  const timer = live
    ? setInterval(() => {
        if (!busy) {
          busy = true;
          current = live
            .tick(publish)
            .catch(() => log("progress update unavailable"))
            .finally(() => {
              busy = false;
            });
        }
      }, 650)
    : null;
  try {
    while (!signal.aborted) {
      const { card } = await hub.nextCard(50);
      if (!card) continue;
      await current;
      busy = true;
      try {
        const c = active();
        if (card.ref && !card.result) {
          await hub.delivered(card.id, card.version, card.ref);
          continue;
        }
        const avatars = new Avatars({ ...c, signal, log });
        const payload = await renderReply(card, c.rule, c.stateDir, (url) => avatars.resolve(url));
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
    live?.close();
  }
}
