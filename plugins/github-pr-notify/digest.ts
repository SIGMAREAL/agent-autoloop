// Only the active delivery channel mutates this projection. Hub receipts remain per PR.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { origin, savePlan } from "@agent-autoloop/a2ui/pages";
import { pullDigest, renderA2ui } from "@agent-autoloop/feishu-adapter";
import { key, validatePR, run, type PR, type Config } from "./core.ts";

const minute = 60000,
  day = 1440 * minute;
type Batch = {
  layout?: number;
  start: number;
  sent: number;
  first: number;
  ref: string | null;
  dirty: boolean;
  rows: PR[];
};
type State = { groups: Batch[]; offset: number; history?: PR[] };
type Send = (card: any, key: string, ref: string | null) => Promise<string>;
const newest = (a: PR, b: PR) => Date.parse(b.createdAt) - Date.parse(a.createdAt);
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
    const card = await renderA2ui(
      pullDigest(
        rows.filter((p) => !p.mergedAt),
        group.start,
        this.url,
      ),
      { image: this.image, update: true },
    );
    const ref = await this.send(card, "autoloop-pr-" + group.first, group.ref);
    if (!/^om_[\w-]+$/.test(ref) || (group.ref && ref !== group.ref)) throw Error("飞书未确认原消息");
    group.ref = ref;
    group.layout = 2;
    group.sent ||= now;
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
    const time = Date.parse(p.createdAt);
    let group = groups.find(
      (b) => time >= b.start && time < b.start + windowMs && (!b.sent || now - b.sent < 14 * day),
    );
    // Polls visit repositories in catalog order. Prefer an existing window before
    // moving a later window earlier, and never extend a window past 30 minutes.
    if (!group) {
      group = groups.find(
        (b) =>
          time < b.start && Date.parse(b.rows[0].createdAt) - time < windowMs && (!b.sent || now - b.sent < 14 * day),
      );
      if (group) group.start = time;
    }
    if (!group) {
      group = { start: time, sent: 0, first: id, ref: null, dirty: true, rows: [] };
      groups.unshift(group);
    }
    group.rows.unshift(p);
    group.rows.sort(newest);
    group.dirty = true;
    this.save();
    return this.publish(group, now);
  }
  async refresh(query: (rows: PR[]) => Promise<PR[]>, now = Date.now()) {
    const groups = this.state.groups;
    const eligible = groups
      .filter((b) => b.ref)
      .flatMap((b) => b.rows)
      .filter((p) => !p.mergedAt && this.c.repositories.includes(p.repo));
    const offset = this.state.offset % Math.max(1, eligible.length);
    const batch = eligible.slice(offset, offset + 40);
    const updates = new Map((batch.length ? await query(batch) : []).map((p) => [key(p), p]));
    this.state.offset = offset + batch.length;
    let changed = eligible.length > 40;
    for (const b of groups) {
      if (!b.ref) continue;
      b.rows = b.rows.map((p) => {
        const next = updates.get(key(p));
        if (
          !next ||
          next.repo !== p.repo ||
          next.number !== p.number ||
          (next.updatedAt && p.updatedAt && next.updatedAt < p.updatedAt)
        )
          return p;
        if (p.state === next.state && p.mergedAt === next.mergedAt && p.draft === next.draft && p.title === next.title)
          return p;
        changed = true;
        b.dirty = true;
        return validatePR(this.c, next);
      });
    }
    if (changed) this.save();
    const failures = [];
    for (const b of groups) {
      if (!b.ref || (!b.dirty && b.layout === 2) || now - b.sent >= 14 * day) continue;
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
