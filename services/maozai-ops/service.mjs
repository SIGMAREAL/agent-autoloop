import { rate, ratingFor } from "../feedback/ai/page-rating.mjs";
import { pullFeed } from "./pull-feed.mjs";
import { checkGrant, pass } from "../feedback/ai/operation-scope.mjs";
import { paired, pairBrowser, forgetBrowser } from "../feedback/ai/browser-pair.mjs";
import { decision } from "../feedback/ai/work-orders.mjs";
import { libraryPage } from "../feedback/ai/workspace.mjs";
import { permissions, source } from "../../platforms/core/policy.mjs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { readFileSync, mkdirSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { connector } from "./connector.mjs";
import { configure, sessionUser, authorize, deny, deviceLogin, hash, members, token } from "./access.mjs";
import { checkControl, controlActor, controlRequest, controlPage, patcher } from "../feedback/ai/controls.mjs";
import { openConfirmation } from "./confirmation.mjs";
import { editPlan, liveData } from "./data.mjs";
import { origin, loadPlan, savePlan } from "../feedback/ai/view-link.mjs";

const read = (path) => JSON.parse(readFileSync(path, "utf8"));
export function sessions(dir) {
  const db = new DatabaseSync(join(dir, "sessions.sqlite"));
  db.exec("CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user TEXT NOT NULL, expires INTEGER NOT NULL)");
  return {
    issue(user) {
      db.prepare("DELETE FROM sessions WHERE expires<=?").run(Date.now());
      const secret = token();
      db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(
        hash(secret),
        JSON.stringify(sessionUser(user)),
        Date.now() + 30 * 86400000,
      );
      return secret;
    },
    find(secret) {
      const row =
        secret && db.prepare("SELECT user FROM sessions WHERE token=? AND expires>?").get(hash(secret), Date.now());
      return row ? JSON.parse(row.user) : null;
    },
    revoke(secret) {
      if (secret) db.prepare("DELETE FROM sessions WHERE token=?").run(hash(secret));
    },
    close() {
      db.close();
    },
  };
}
export function configFrom(dir, pages) {
  const c = configure(dir, pages, read);
  const p = permissions(c.ai);
  if (p.eventType !== source().eventType) deny();
  return c;
}
export function service(c, store, { login = deviceLogin(c), member = members(c), query = liveData } = {}) {
  const auth = sessions(store);
  let inFlight = 0;
  return async ({ op, id, session, pending, edits, operationSession, device, pair }) => {
    if (op === "logout") {
      forgetBrowser(store, device, pair);
      if (operationSession) pass(store, id, "logout", operationSession);
      else auth.revoke(session);
      return { status: 200 };
    }
    const withRating = (subject, response) => {
      if (op !== "view" || !response?.data) return response;
      const rating = ratingFor(store, id, subject);
      return rating ? { ...response, data: { ...response.data, rating } } : response;
    };
    let plan;
    try {
      plan = loadPlan(store, id);
    } catch {
      deny(404);
    }
    if (op === "locate") return { status: plan.source === "control" && plan.grant ? 200 : 404 };
    if (["exchange", "pair", "pair_poll"].includes(op) || plan.grant) {
      if (
        !plan.grant ||
        plan.source !== "control" ||
        !c.controlFiles ||
        !c.ai?.access ||
        !["view", "rate", "answer", "exchange", "pair", "pair_poll"].includes(op)
      )
        deny();
      const subject = plan.scope.slice(3);
      const cfg = c.controlFiles
        .map(read)
        .find(
          (x) =>
            x.access?.direct &&
            x.access.route === plan.route &&
            x.access.file === c.ai.access.file &&
            x.viewStore === store &&
            x.allowedConversations?.includes(subject),
        );
      if (!cfg || !/^dm:[a-f0-9]{64}$/.test(plan.scope)) deny();
      const r = controlActor(cfg, subject);
      try {
        checkGrant(cfg, r, plan);
        if (op === "exchange") return { status: 200, operationSession: pass(store, id, "exchange", edits?.launch) };
        if (op === "pair" || op === "pair_poll") {
          checkControl(cfg, r, plan.kind);
          return pairBrowser(store, plan, id, op, pair, device);
        }
        if (!paired(store, plan, device)) {
          if (!operationSession) deny(428);
          try {
            pass(store, id, "session", operationSession);
          } catch (error) {
            if (op === "view" && error.message === "access_denied") deny(428);
            throw error;
          }
        }
        if (op === "view" && edits && Object.keys(edits).length) deny(400);
        if (inFlight >= 6) deny(429);
        inFlight++;
        try {
          if (op === "rate") {
            checkControl(cfg, r, plan.kind);
            return await rate(store, id, subject, plan, edits);
          }
          const item = await controlRequest(cfg, r, id, op === "answer" ? edits : null);
          return withRating(subject, { status: 200, data: controlPage(item) });
        } finally {
          inFlight--;
        }
      } catch (error) {
        if (error.message === "access_denied") deny(error.status || 403);
        if (error.message.startsWith("stale_")) deny(409);
        if (error.name === "ZodError") deny(400);
        throw error;
      }
    }
    const document = plan.source === "document",
      confirmation = plan.source === "confirmation";
    const policy = document || confirmation ? { ...c, chats: [...c.chats, ...(c.pageChats || [])] } : c;
    if (op === "start") {
      const { handle, ...data } = await login.start();
      return { status: 200, pending: handle, data };
    }
    if (op === "poll") {
      const user = await login.poll(pending);
      if (!user) return { status: 202 };
      await authorize(user, plan, policy, member);
      auth.revoke(session);
      return { status: 200, session: auth.issue(user) };
    }
    const user = auth.find(session);
    if (!user) deny(401);
    if (inFlight >= 6) deny(429);
    inFlight++;
    try {
      const actor = await authorize(user, plan, policy, member);
      if (plan.source === "control" || plan.source === "order") {
        if (
          !c.controlFiles ||
          !c.ai?.access ||
          !["answer", "rate", "view"].includes(op) ||
          (op === "view" && edits && Object.keys(edits).length)
        )
          deny(400);
        const subject = hash(actor);
        const file = c.controlFiles.find((path) => {
          const x = read(path);
          return (
            x.access?.direct &&
            x.access.file === c.ai.access.file &&
            x.viewStore === store &&
            (x.members ? true : x.allowedConversations?.includes(subject))
          );
        });
        if (!file) deny();
        const cfg = read(file),
          r = controlActor(cfg, subject);
        try {
          if (op === "rate") {
            if (plan.source === "order") decision(cfg, r, id, undefined);
            else checkControl(cfg, r, plan.kind);
            return await rate(store, id, subject, plan, edits);
          }
          if (plan.source === "order") {
            if (op === "answer" && (!edits || Object.keys(edits).length !== 1 || typeof edits.choice !== "string"))
              deny(400);
            return withRating(subject, {
              status: 200,
              data: decision(cfg, r, id, op === "answer" ? edits.choice : undefined),
            });
          }
          const item = await controlRequest(cfg, r, id, op === "answer" ? edits : null, {
            patch: await patcher(cfg, file, r),
          });
          return withRating(subject, { status: 200, data: controlPage(item) });
        } catch (e) {
          if (e.message === "access_denied") deny();
          if (e.message.startsWith("stale_")) deny(409);
          if (e.name === "ZodError" || /^(invalid|unsupported|unknown|ambiguous)_/.test(e.message)) deny(400);
          throw e;
        }
      }
      const subject = hash(actor);
      if (op === "rate") {
        if (confirmation) openConfirmation(c.bugs, plan, actor, "view");
        if (plan.source === "library" && c.ai?.viewStore !== store) deny();
        return await rate(store, id, subject, plan, edits);
      }
      if (confirmation) {
        const result = openConfirmation(c.bugs, plan, actor, op, edits);
        if (plan.review === true && op === "answer") await globalThis.autoloopPersist?.();
        return withRating(subject, result);
      }
      if (plan.source === "library") {
        if (op !== "view" || (edits && Object.keys(edits).length) || c.ai?.viewStore !== store) deny(400);
        return withRating(subject, { status: 200, data: libraryPage(c.ai, plan) });
      }
      if (document) {
        if (op !== "view" || (edits && Object.keys(edits).length)) deny(400);
        if (plan.feed === "pulls") return withRating(subject, await pullFeed(c, store, plan, id));
        return withRating(subject, { status: 200, data: { title: plan.title, surface: plan.surface, document: true } });
      }
      let effective;
      try {
        effective = editPlan(plan, edits);
      } catch {
        deny(400);
      }
      if (op === "save") return { status: 200, data: { id: savePlan(store, effective) } };
      if (op !== "view") deny(400);
      return withRating(subject, { status: 200, data: await query(c.ai, effective, AbortSignal.timeout(42000)) });
    } finally {
      inFlight--;
    }
  };
}
// Resolve even old /v/ links on the lease holder. Keep platform sessions on their separate bridge.
export function connectOperations(path, key) {
  const ai = read(path);
  if (!ai.viewStore || !ai.access?.direct || !ai.mcpGrantFile) throw Error("missing_control_config");
  const run = service({ ai, controlFiles: [path] }, ai.viewStore, { login: {}, member: () => false });
  connector(origin, { key }, (request) => {
    if (!["locate", "rate", "exchange", "view", "answer", "logout", "pair", "pair_poll"].includes(request.op)) deny();
    return run({ ...request, session: undefined, pending: undefined });
  });
}
export function connect(cfg) {
  const c = configFrom(cfg.configDir, cfg.pages);
  if (!/^[a-f0-9]{64}$/.test(cfg.key)) throw Error("bad_connector_config");
  mkdirSync(cfg.store, { recursive: true, mode: 0o700 });
  const run = service(c, cfg.store);
  connector(origin, cfg, run);
}
if (import.meta.main ?? (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)) {
  process.umask(0o077);
  connect(read(process.argv[2]));
}
