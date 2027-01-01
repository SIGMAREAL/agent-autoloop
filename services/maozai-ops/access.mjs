import { requireRight, policy, realm } from "../../platforms/core/rbac.mjs";
import { hash, deny } from "../../platforms/core/access.mjs";
import { identity } from "../../platforms/core/policy.mjs";
export { hash, deny, token } from "../../platforms/core/access.mjs";
export const { members, deviceLogin, userId, sessionUser, configFrom: configure } = await identity();
export async function authorize(user, plan, c, member) {
  const actor = userId(user, c);
  if (plan.source === "library" && (!c.ai?.access || plan.realm !== c.ai.access.realm)) deny();
  if ((plan.detail || plan.source === "invitations") && plan.scope !== c.detail) deny();
  const direct = plan.scope === "dm:" + hash(actor);
  if (!direct && (!c.chats.includes(plan.scope) || !(await member(plan.scope, actor)))) deny();
  if (c.ai?.platform && !c.ai.access) deny();
  if (c.ai?.access) {
    const { file } = c.ai.access;
    const id = hash(actor),
      tenant = realm(c.ai.platform, c.tenant, c.appId);
    const conversation = direct ? id : hash(plan.scope);
    const route = Object.entries(policy(file).routes).find(
      ([, s]) =>
        s.realm === tenant &&
        (direct ? s.direct && (!s.only || s.only === id) && s.exclude !== id : s.conversation === conversation),
    );
    if (!route) deny();
    const r = { platform: c.ai.platform, realm: tenant, route: route[0], actor: id, conversation };
    requireRight(file, r, "pages");
    if (plan.source === "order") {
      if (!direct || plan.realm !== tenant) deny();
      requireRight(file, r, "develop");
    } else if (plan.source === "library") {
      if (direct || plan.realm !== tenant) deny();
      requireRight(file, r, "knowledge");
      requireRight(file, r, "history");
    } else if (plan.source === "control") {
      if (!direct || plan.realm !== tenant || !["invite", "access", "business", "service"].includes(plan.kind)) deny();
      requireRight(file, r, plan.kind === "access" ? "configuration" : plan.kind === "service" ? "chat" : plan.kind);
    } else if (plan.source !== "document")
      requireRight(file, r, plan.source === "confirmation" ? "bugs" : "statistics");
    if (plan.source === "invitations" && c.ai.operationsStats?.labelTable) {
      requireRight(file, r, "knowledge");
      requireRight(file, r, "history");
    }
    if (plan.detail || plan.source === "invitations") requireRight(file, r, "detail");
  }
  return actor;
}
