import { DatabaseSync } from "node:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { creationEvidence } from "./bug-investigation.mjs";
import { queryEvents } from "../../maozai-ops/onboarding.mjs";
import { invokeJob } from "../../../platforms/core/rbac.mjs";
import { privateData } from "./tools.mjs";
import { readInbox } from "./bug-inbox.mjs";
export function incidentIdentity(body = "") {
  const names = new Set(
    [
      ...body.matchAll(
        /(?:正在寻找|宠物名(?:称)?[为：:]?|接回|创建宠物)\s*[“「『"‘]([\p{L}\p{N}_ -]{1,32})[”」』"’]/gu,
      ),
    ].map((x) => x[1].trim()),
  );
  return {
    delivery: /<!--\s*petwins-feedback:([a-f0-9]{64})\s*-->/.exec(body)?.[1],
    petName: names.size === 1 ? [...names][0] : undefined,
  };
}
function sourceRecord(c, issue) {
  const inbox = readInbox(c);
  const current = inbox.find((e) => e.issue === issue.number && e.repo === c.repo && e.decision === "created");
  const related = inbox
    .filter(
      (e) =>
        e.issue === issue.number &&
        e.repo === c.repo &&
        e.decision === "duplicate" &&
        e.bug &&
        ["report", "repeat", "followup"].includes(e.kind),
    )
    .sort((a, b) => b.at - a.at)
    .slice(0, 5);
  const additions = [];
  if (related.length) {
    const store = new DatabaseSync(join(c.stateDir, "feedback.sqlite"), { readOnly: true });
    try {
      const note = store.prepare("SELECT json_extract(envelope,'$.message.text') AS note FROM feedback WHERE id=?");
      for (const r of related) {
        const text = note.get(r.id)?.note;
        if (typeof text === "string" && !privateData(text)) additions.push(text.slice(0, 600));
      }
    } finally {
      store.close();
    }
  }
  const original = originalRecord(c, issue, current);
  return {
    ...original,
    media: original?.media ?? [],
    additions,
    state: original || additions.length ? "matched" : "missing",
  };
}
function originalRecord(c, issue, current) {
  const g = c.bugGovernance;
  const archived =
    g.source &&
    !g.primary &&
    JSON.parse(readFileSync(g.historyFile, "utf8")).cases.find((x) => x.number === issue.number);
  const file = current
    ? join(c.stateDir, "feedback.sqlite")
    : archived && join(c.stateDir, "../issue258/feedback.sqlite");
  if (!file || !existsSync(file)) return;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const records = db
      .prepare(
        "SELECT w.feedback_id id,w.draft,f.envelope FROM issue_write_attempts w JOIN feedback f ON f.id=w.feedback_id WHERE w.issue=? AND w.state='created' AND w.feedback_id=? LIMIT 2",
      )
      .all(issue.number, current?.id ?? incidentIdentity(issue.body ?? "").delivery ?? "");
    if (records.length !== 1) return;
    const row = records[0],
      draft = JSON.parse(row.draft),
      source = JSON.parse(row.envelope).source;
    const at = Number(source.createdAt) || Date.parse(source.createdAt);
    if (!current && !archived.events.some((e) => e.kind === "report" && e.at === at)) return;
    const { petName } = incidentIdentity(draft.body);
    // Only the references selected for this issue, never neighbouring messages.
    const q = db.prepare("SELECT bytes FROM resources WHERE feedback_id=? AND position=? AND length(bytes)<=67108864");
    const media = [];
    let budget = 96 * 1024 * 1024;
    for (const ref of (draft.attachments ?? []).slice(0, 10)) {
      if (ref.deliveryId !== row.id || !Number.isSafeInteger(ref.index)) continue;
      const found = q.get(row.id, ref.index);
      if (!found || found.bytes.length > budget) continue;
      const bytes = Buffer.from(found.bytes),
        sig = bytes.subarray(0, 12).toString("hex");
      const ext = sig.startsWith("89504e470d0a1a0a")
        ? "png"
        : sig.startsWith("ffd8ff")
          ? "jpg"
          : sig.startsWith("1a45dfa3")
            ? "webm"
            : sig.slice(8, 16) === "66747970"
              ? "mp4"
              : sig.startsWith("52494646") && sig.endsWith("57454250")
                ? "webp"
                : null;
      if (!ext) continue;
      media.push({ ext, bytes });
      budget -= bytes.length;
    }
    const first = media.find((m) => ["png", "jpg", "webp"].includes(m.ext) && m.bytes.length <= 480000);
    const image = first ? { ext: first.ext, bytes: first.bytes.toString("base64") } : undefined;
    const pixels =
      first?.ext === "png" && first.bytes.length >= 24
        ? first.bytes.readUInt32BE(16) + " × " + first.bytes.readUInt32BE(20)
        : undefined;
    return { petName, at, image, pixels, media };
  } finally {
    db.close();
  }
}
export async function transitionTrail({ sid, owner, at, started }, query) {
  if (
    !/^[a-zA-Z0-9_-]{16,128}$/.test(sid) ||
    !owner ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(owner) ||
    !Number.isSafeInteger(at)
  )
    return [];
  const start =
      Number.isSafeInteger(started) && started <= at
        ? Math.max(at - 86400000, Math.min(started, at - 600000))
        : at - 600000,
    end = at + 120000;
  const { results } = await query(
    "SELECT toUnixTimestamp64Milli(timestamp), properties.to_state, properties.environment FROM events WHERE distinct_id='" +
      owner +
      "' AND properties.session_id='" +
      sid +
      "' AND properties.$session_id='" +
      sid +
      "' AND properties.analytics_source='app' AND properties.environment IN ('prod','dev') AND event='onboarding_transition' AND timestamp BETWEEN fromUnixTimestamp64Milli(" +
      start +
      ") AND fromUnixTimestamp64Milli(" +
      end +
      ") ORDER BY timestamp LIMIT 1000",
  );
  return results
    .filter(
      ([ms, state]) =>
        +ms >= start && +ms <= end && /^(newPet|adoption|existingPet|onboarding)\.[a-zA-Z0-9_.-]{1,96}$/.test(state),
    )
    .map(
      ([ms, state, env]) =>
        new Date(+ms + 28800000).toISOString().slice(0, 19).replace("T", " ") +
        " " +
        state +
        (env === "dev" ? " [dev]" : ""),
    );
}
function versionRef(g, v) {
  if (!g.source || !/^\d+\.\d+\.\d+$/.test(v)) return;
  const git = (...args) =>
    execFileSync("git", ["--no-lazy-fetch", "-C", g.source, ...args], {
      encoding: "utf8",
      timeout: 10000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  for (const ref of ["refs/tags/v" + v, "refs/remotes/origin/release/" + v]) {
    try {
      return { sha: git("rev-parse", "--verify", ref + "^{commit}"), kind: "版本引用", ref };
    } catch {}
  }
  const candidates = git(
    "log",
    "refs/remotes/origin/" + g.base,
    "--fixed-strings",
    "--grep=prepare " + v + " ",
    "--max-count=2",
    "--format=%H",
  ).split("\n");
  if (candidates.length === 1 && /^[a-f0-9]{40}$/.test(candidates[0]))
    return { sha: candidates[0], kind: "版本准备提交，未验证安装包一致性" };
}
export async function collectIncident(c, issue, retain) {
  const g = c.bugGovernance;
  if (!g?.live || !c.authority || !g.diagnostics) return;
  const checks = [];
  async function inspect(id, fn) {
    let result;
    try {
      result = await invokeJob(c.authority, id, { repo: c.repo, issue: issue.number }, fn);
    } catch (e) {
      if (e.message === "access_denied") throw e;
      checks.push({ id, status: "unavailable" });
      return;
    }
    checks.push({ id, status: result?.state ?? (result && result.length !== 0 ? "matched" : "missing") });
    return result;
  }
  const source = await inspect("conversation.feedback", () => sourceRecord(c, issue));
  const { image, pixels, petName, at } = source ?? {};
  if (source?.media.length) retain?.(source.media);
  const facts = { checks, pixels };
  let identity;
  if (petName && Number.isSafeInteger(at) && g.source) {
    const evidence = await inspect("petwins.creation.timeline", () =>
      creationEvidence({ petName, at }, g.diagnostics.reader, undefined, undefined, (value) => {
        identity = value;
      }),
    );
    if (evidence?.state === "candidate") {
      facts.environment = evidence.environment;
      facts.timeline = evidence.timeline;
      facts.events = evidence.events;
      facts.release = await inspect("github.release", () => versionRef(g, evidence.version));
      facts.transitions = await inspect("posthog.transitions", () =>
        transitionTrail(identity, (q) => queryEvents(readFileSync(g.diagnostics.onboardingKeyFile, "utf8").trim(), q)),
      );
    }
  }
  return { facts, image, identity, additions: source?.additions };
}
