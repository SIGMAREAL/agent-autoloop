// Only the active delivery channel mutates this projection. Hub receipts remain per PR.
import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { origin, savePlan } from "@agent-autoloop/a2ui/pages";
import { pullDigest, renderA2ui } from "@agent-autoloop/feishu-adapter";
import { key, validatePR, run, type PR, type Config } from "./core.ts";

const minute = 60000,
  day = 1440 * minute;
type Row = PR & { activity?: number };
type Batch = {
  attempt?: { hash: string; at: number };
  layout?: number;
  start: number;
  sent: number;
  first: number | string;
  ref: string | null;
  dirty: boolean;
  rows: Row[];
};
type State = { groups: Batch[]; offset: number; history?: PR[] };
type Send = (card: any, key: string, ref: string | null) => Promise<string>;
const activity = (p: Row) => p.activity ?? Date.parse(p.createdAt);
const newest = (a: Row, b: Row) => activity(b) - activity(a);
const status = (p: PR) => (p.mergedAt ? "merged" : p.state === "closed" ? "closed" : p.draft ? "draft" : "open");
const layout = 3;
const windowMs = 30 * minute;
export class Digest {
  readonly c: Config;
  readonly file: string;
  readonly url: string;
  readonly state: State;
  readonly send: Send;
  readonly image?: (url: string) => Promise<string | null>;
  constructor(c: Config, send: Send, image?: (url: string) => Promise<string | null>) {
    this.c = c;
    this.send = send;
    this.image = image;
    const id = savePlan(c.viewStore!, { source: "document", scope: c.chatId, feed: "pulls" });
    this.url = origin + "/v/" + id;
    this.file = join(c.viewStore!, "pulls-" + id + ".json");
    try {
      this.state = JSON.parse(readFileSync(this.file, "utf8"));
    } catch (e: any) {
      if (e.code !== "ENOENT") throw e;
      this.state = { groups: [], offset: 0 };
    }
  }
  save() {
    const tmp = this.file + ".tmp";
    writeFileSync(tmp, JSON.stringify(this.state), { mode: 0o600, flush: true });
    renameSync(tmp, this.file);
  }
  async publish(group: Batch, now: number) {
    const rows = group.rows.filter((p) => this.c.repositories.includes(p.repo));
    if (!rows.length) throw Error("无授权仓库");
    const card = await renderA2ui(pullDigest(rows, group.start, this.url), { image: this.image, update: true });
    // Idempotent send can return the receipt of an earlier payload. Remember
    // that payload across crashes and patch the returned message if it changed.
    const hash = createHash("sha256").update(JSON.stringify(card)).digest("hex");
    const sync = !group.ref && group.attempt && group.attempt.hash !== hash;
    if (!group.ref && !group.attempt) {
      group.attempt = { hash, at: now };
      this.save();
    }
    const id = "autoloop-pr-" + group.first;
    const ref = await this.send(card, id, group.ref);
    if (!/^om_[\w-]+$/.test(ref) || (group.ref && ref !== group.ref)) throw Error("飞书未确认原消息");
    group.ref = ref;
    group.sent ||= group.attempt?.at ?? now;
    delete group.attempt;
    if (sync) {
      this.save();
      if ((await this.send(card, id, ref)) !== ref) throw Error("飞书未确认原消息");
    }
    group.layout = layout;
    group.dirty = false;
    this.save();
    return ref;
  }
  async add(input: PR, id: number, now = Date.now()) {
    const p = validatePR(this.c, input);
    const groups = this.state.groups;
    const found = groups.find((b) => b.rows.some((row) => key(row) === key(p)));
    if (found) return found.ref && !found.dirty ? found.ref : this.publish(found, now);
    // A pull already merged at first observation belongs only in the history.
    if (this.state.history?.some((row) => key(row) === key(p))) return null;
    if (p.mergedAt) {
      (this.state.history ??= []).push(p);
      this.save();
      return null;
    }
    const group = this.record(p, id, Date.parse(p.createdAt), now);
    this.save();
    return this.publish(group, now);
  }
  private record(p: PR, id: number | string, time: number, now: number) {
    const groups = this.state.groups;
    const writable = (b: Batch) => (b.ref ? now - b.sent < 14 * day : !b.attempt || now - b.attempt.at < windowMs);
    let group = groups.find((b) => time >= b.start && time < b.start + windowMs && writable(b));
    // Polls visit repositories in catalog order. Prefer an existing window before
    // moving a later window earlier, and never extend a window past 30 minutes.
    if (!group) {
      group = groups.find((b) => time < b.start && activity(b.rows[0]) - time < windowMs && writable(b));
      if (group) group.start = time;
    }
    if (!group) {
      group = { start: time, sent: 0, first: id, ref: null, dirty: true, rows: [] };
      groups.unshift(group);
    }
    group.rows = group.rows.filter((row) => key(row) !== key(p));
    group.rows.unshift({ ...p, activity: time });
    group.rows.sort(newest);
    group.dirty = true;
    return group;
  }
  async refresh(query: (rows: PR[]) => Promise<PR[]>, now = Date.now()) {
    const groups = this.state.groups;
    const tracked = groups
      .filter((b) => b.ref)
      .flatMap((b) => b.rows)
      .filter((p) => !p.mergedAt && this.c.repositories.includes(p.repo));
    const eligible = [...new Map(tracked.map((p) => [key(p), p])).values()];
    const offset = this.state.offset % Math.max(1, eligible.length);
    const batch = eligible.slice(offset, offset + 40);
    const updates = new Map((batch.length ? await query(batch) : []).map((p) => [key(p), p]));
    this.state.offset = offset + batch.length;
    let changed = eligible.length > 40;
    // Only transitions of a previously announced PR create activity. Keep the
    // original creation time for the detail page and the original order on old cards.
    const transitions: { p: PR; time: number }[] = [];
    for (const p of batch) {
      const next = updates.get(key(p));
      if (
        !next ||
        next.repo !== p.repo ||
        next.number !== p.number ||
        (next.updatedAt && p.updatedAt && next.updatedAt < p.updatedAt)
      )
        continue;
      const value = validatePR(this.c, next);
      const moved = status(p) !== status(value);
      if (!moved && p.title === value.title) continue;
      for (const group of groups) {
        const i = group.rows.findIndex((row) => key(row) === key(p));
        if (i < 0) continue;
        group.rows[i] = { ...value, activity: activity(group.rows[i]) };
        group.dirty = true;
      }
      changed = true;
      if (moved) {
        const event = Date.parse(value.mergedAt ?? value.updatedAt ?? "");
        const time = Number.isFinite(event) && event >= Date.parse(p.createdAt) && event <= now ? event : now;
        if (now - time < 14 * day) transitions.push({ p: value, time });
      }
    }
    for (const { p, time } of transitions.sort((a, b) => a.time - b.time)) {
      this.record(p, "s" + time.toString(36) + "-" + key(p).slice(0, 14), time, now);
    }
    if (changed) this.save();
    const failures = [];
    for (const b of groups) {
      if (!b.dirty && b.layout === layout) continue;
      if (b.ref && now - b.sent >= 14 * day) continue;
      if (!b.ref && b.attempt && now - b.attempt.at >= windowMs) continue;
      try {
        await this.publish(b, now);
      } catch (e) {
        failures.push(e);
      }
    }
    if (failures.length) throw failures[0];
  }
}

// One bounded query across repositories, including repositories without a recent opening.
export async function checkPulls(c: Config, rows: PR[]) {
  const fields = rows.map((p, i) => {
    const [owner, name] = p.repo.split("/");
    return (
      "r" +
      i +
      ":repository(owner:" +
      JSON.stringify(owner) +
      ", name:" +
      JSON.stringify(name) +
      "){databaseId nameWithOwner pullRequest(number:" +
      p.number +
      "){number state isDraft mergedAt updatedAt title headRefName}}"
    );
  });
  const raw = await run(
    c.ghCommand,
    ["api", "--hostname", "github.com", "graphql", "--input", "-"],
    JSON.stringify({ query: "query{" + fields.join(" ") + "}" }),
  );
  const { data } = JSON.parse(raw);
  if (!data) throw Error("GitHub 未返回状态");
  return rows.flatMap((p, i) => {
    const r = data["r" + i],
      v = r?.pullRequest;
    if (
      r?.nameWithOwner?.toLowerCase() !== p.repo ||
      v?.number !== p.number ||
      !["OPEN", "CLOSED", "MERGED"].includes(v.state) ||
      typeof v.isDraft !== "boolean" ||
      !Number.isFinite(Date.parse(v.updatedAt)) ||
      (p.identity?.startsWith("id:") && p.identity !== "id:" + r.databaseId)
    )
      return [];
    const prefixes = c.privateBranches?.[p.repo] ?? [];
    if ([prefixes].flat().some((prefix) => v.headRefName?.startsWith(prefix))) return [];
    return [
      validatePR(c, {
        ...p,
        title: v.title,
        state: v.state === "OPEN" ? "open" : "closed",
        draft: v.isDraft,
        mergedAt: v.mergedAt,
        updatedAt: v.updatedAt,
      }),
    ];
  });
}
