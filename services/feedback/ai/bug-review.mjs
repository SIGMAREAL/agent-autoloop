// The only live reviewer obtains identity from the authenticated session and re-reads the grant on every check.
import { hash, policy } from "../../../platforms/core/rbac.mjs";
import { digest } from "./governance.mjs";
import { privateData } from "./tools.mjs";
import { randomUUID } from "node:crypto";
export function ownerReviewer(c) {
  return {
    identity(actor) {
      const g = c.bugGovernance,
        a = c.access;
      if (
        !actor ||
        actor !== g.ownerOpenId ||
        !g.live ||
        g.mode !== "review" ||
        g.delivery?.reviewer !== "owner" ||
        a?.route !== "bugs" ||
        a.direct ||
        c.allowedConversations?.length !== 1 ||
        hash(g.target) !== c.allowedConversations[0]
      )
        return null;
      const p = policy(a.file),
        id = hash(actor);
      return p.operator?.actor === id &&
        p.operator.realm === a.realm &&
        p.operator.platform === c.platform &&
        p.owner.includes(a.realm + ":" + id)
        ? id
        : null;
    },
  };
}
export function mayRepair(p) {
  return Boolean(p?.eligible && p.decision === "approve" && p.reviewer && p.reviewer === p.owner && !p.invalid);
}
export const choices = {
  approve: "批准修复",
  revise: "打回重查",
  ask: "补充信息",
  hold: "暂缓处理",
  decline: "无需修复",
};
export function reviewStore(db, c, reviewer = ownerReviewer(c)) {
  db.exec(`PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS bug_plans(id TEXT PRIMARY KEY, repo TEXT, number INTEGER, created INTEGER, content TEXT,owner TEXT,eligible INTEGER,decision TEXT,reviewer TEXT,note TEXT,at INTEGER,claimed INTEGER,invalid TEXT,result TEXT);
 CREATE INDEX IF NOT EXISTS bug_case ON bug_plans(repo,number);
 CREATE TABLE IF NOT EXISTS bug_plan_audit(id TEXT,at INTEGER,action TEXT,actor TEXT,note TEXT)`);
  const audit = (id, action, actor = null, note = null) =>
    db.prepare("INSERT INTO bug_plan_audit VALUES(?,?,?,?,?)").run(id, Date.now(), action, actor, note);
  const transaction = (fn) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  };
  const get = (id) => {
    const row = db.prepare("SELECT * FROM bug_plans WHERE id=?").get(id);
    if (!row) return null;
    const { content, ...rest } = row;
    if (digest([row.repo, row.number, row.owner, content]) !== id) throw Error("invalid_plan");
    return { ...rest, ...JSON.parse(content) };
  };
  const identity = () => reviewer.identity(c.bugGovernance.ownerOpenId);
  const scope = (p, repo, n, revision, base) =>
    Boolean(
      p &&
      p.repo === repo &&
      p.number === n &&
      p.revision === revision &&
      p.analysis.base === base &&
      p.owner === identity() &&
      p.branch === c.bugGovernance.base &&
      p.repositoryId === (c.bugGovernance.repositories?.[repo]?.id ?? null),
    );
  const actionable = (p, actor) =>
    !!(
      p &&
      !p.invalid &&
      !p.claimed &&
      (!p.decision || ["hold", "ask"].includes(p.decision)) &&
      p.owner &&
      reviewer.identity(actor) === p.owner
    );
  function propose(repo, n, title, revision, analysis) {
    const owner = identity();
    if (!owner || repo !== c.repo || !/^[a-f0-9]{40}$/.test(analysis.base)) throw Error("unbound_plan");
    const eligible = Number(
      !!(
        analysis.ready &&
        analysis.root &&
        analysis.evidence &&
        analysis.test &&
        analysis.fix &&
        analysis.scope &&
        analysis.steps &&
        !analysis.emergency &&
        !analysis.gap
      ),
    );
    const content = JSON.stringify({
      title,
      revision,
      analysis,
      nonce: randomUUID(),
      branch: c.bugGovernance.base,
      repositoryId: c.bugGovernance.repositories?.[repo]?.id ?? null,
      eligible,
    });
    const id = digest([repo, n, owner, content]);
    return transaction(() => {
      db.prepare(
        "UPDATE bug_plans SET invalid='superseded' WHERE repo=? AND number=? AND invalid IS NULL AND claimed IS NULL",
      ).run(repo, n);
      db.prepare("INSERT INTO bug_plans(id,repo,number,created,content,owner,eligible) VALUES(?,?,?,?,?,?,?)").run(
        id,
        repo,
        n,
        Date.now(),
        content,
        owner,
        eligible,
      );
      audit(id, "propose");
      if (Number.isSafeInteger(analysis.tokens)) audit(id, "diagnosis_tokens", null, String(analysis.tokens));
      return get(id);
    });
  }
  function answer(id, actor, choice, note = "") {
    return transaction(() => {
      const p = get(id);
      if (
        !actionable(p, actor) ||
        !Object.hasOwn(choices, choice) ||
        p.decision === choice ||
        (!p.eligible && choice === "approve") ||
        typeof note !== "string" ||
        note.length > 200 ||
        privateData(note) ||
        /[<>@\r\n]|https?:|(?:token|password|secret)\s*=/i.test(note)
      )
        throw Error("invalid_review");
      const at = Date.now();
      db.prepare("UPDATE bug_plans SET decision=?,reviewer=?,note=?,at=? WHERE id=?").run(
        choice,
        p.owner,
        note.trim(),
        at,
        id,
      );
      audit(id, choice, p.owner, note.trim());
      db.prepare("INSERT INTO bug_pending VALUES(?,?,?)").run(id, randomUUID(), p.number);
      return get(id);
    });
  }
  // An operator can request another investigation, never grant or replace a review.
  function recheck(id, number) {
    return transaction(() => {
      const p = get(id);
      if (!p || p.repo !== c.repo || p.number !== number || p.invalid || p.decision || p.claimed || p.result)
        throw Error("not_pending");
      const at = Date.now();
      db.prepare("UPDATE bug_plans SET decision='revise',at=? WHERE id=?").run(at, id);
      audit(id, "operator_recheck");
      db.prepare("INSERT INTO bug_pending VALUES(?,?,?)").run(id, randomUUID(), number);
      return get(id);
    });
  }
  const claim = (id, ...params) =>
    transaction(() => {
      const p = get(id);
      if (!mayRepair(p) || p.claimed || !scope(p, ...params)) throw Error("approval_required");
      db.prepare("UPDATE bug_plans SET claimed=? WHERE id=?").run(Date.now(), id);
      audit(id, "claim", p.owner);
      return p;
    });
  const authorized = (id, ...params) => {
    const p = get(id);
    return Boolean(p?.claimed && mayRepair(p) && scope(p, ...params));
  };
  function finish(id, result) {
    if (!id) return;
    transaction(() => {
      db.prepare("UPDATE bug_plans SET result=? WHERE id=?").run(result, id);
      audit(id, result);
    });
  }
  const usage = (id, tokens) => audit(id, "repair_tokens", null, String(tokens));
  return { get, usage, recheck, propose, claim, authorized, answer, actionable, finish, scope };
}
