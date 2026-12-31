import { hash, deny } from "../../platforms/core/access.mjs";
import { identity } from "../../platforms/core/policy.mjs";
export { hash, deny, token } from "../../platforms/core/access.mjs";
export const { members, deviceLogin, userId, sessionUser, configFrom: configure } = await identity();
export async function authorize(user, plan, c, member) {
  const actor = userId(user, c);
  if ((plan.detail || plan.source === "invitations") && plan.scope !== c.detail) deny();
  if (plan.scope === "dm:" + hash(actor)) return actor;
  if (!c.chats.includes(plan.scope) || !(await member(plan.scope, actor))) deny();
  return actor;
}
