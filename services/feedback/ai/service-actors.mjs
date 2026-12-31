import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createPublicKey } from "node:crypto";
import { decide } from "../../../platforms/core/rbac.mjs";
const invite = "invitations.create";

// Generate both the initial service policy and subsequent updates from effective DM rights.
export function serviceActors(p, actions) {
  const { platform, realm, actor } = p.operator;
  const actors = [{ realm, platform, actor, actions }];
  const candidates = new Set(
    Object.keys(p.roles)
      .filter((k) => k.startsWith(realm + ":"))
      .map((k) => k.split(":")[1]),
  );
  for (const [route, r] of Object.entries(p.routes)) {
    if (!r.direct || r.only || r.realm !== realm || r.platform !== platform) continue;
    for (const id of Object.keys(r.grants || {})) candidates.add(id);
    for (const id of candidates) {
      if (id === actor) continue;
      const has = (op) => {
        try {
          decide(p, { platform, realm, actor: id, conversation: id, route }, op);
          return true;
        } catch {
          return false;
        }
      };
      const allowed = actions.filter((a) => (a === invite ? has("invite") : has("business")));
      if (allowed.length) actors.push({ platform, realm, actor: id, actions: allowed });
    }
  }
  return actors;
}

// No host, path, shell, key or action name is taken from the model. The receiver
// compares the entire previous authorization set before changing only actors.
export function publishActors(c, before, after) {
  const actions = ["business", invite];
  if (JSON.stringify(serviceActors(before, actions)) === JSON.stringify(serviceActors(after, actions))) return;
  if (!c.access.publisher || !c.businessFile) throw Error("publisher_required");
  const { catalog, privateKey } = JSON.parse(readFileSync(c.businessFile, "utf8"));
  const list = catalog.map((row) => row.action);
  const publicKey = Buffer.from(createPublicKey(privateKey).export({ format: "jwk" }).x, "base64url").toString("hex");
  const old = { publicKey, actions: list, actors: serviceActors(before, list) },
    actors = serviceActors(after, list);
  try {
    const out = execFileSync(c.access.publisher, [], {
      input: JSON.stringify({ old, actors }),
      encoding: "utf8",
      timeout: 20000,
      stdio: ["pipe", "pipe", "pipe"],
    });
    if (out.trim() !== "applied") throw Error();
  } catch {
    throw Error("service_policy_not_confirmed");
  }
}
