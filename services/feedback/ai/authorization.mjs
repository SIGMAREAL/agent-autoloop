import { historyTools } from "./remote-requests.mjs";
import { publishActors } from "./service-actors.mjs";
import { principal, requireRight, tools, assign, roles, decide, policy } from "../../../platforms/core/rbac.mjs";
export function check(c, source, operation) {
  if (!c.access && !c.platform) return;
  if (!c.access) throw Error("access_denied");
  return requireRight(c.access.file, principal(c, source), operation);
}
export function snapshot(c, source) {
  const r = principal(c, source),
    p = policy(c.access.file);
  decide(p, r, "chat");
  return p.routes[r.route].allow.filter((action) => {
    try {
      decide(p, r, action);
      return true;
    } catch {
      return false;
    }
  });
}
export function requestScope(c, inbox, context, name, args, remote) {
  if (!Object.hasOwn(tools, name)) throw Error("unregistered_tool");
  if (!c.access) {
    if (c.platform) throw Error("access_denied");
    if (
      [
        "service_query",
        "service_change",
        "business_operation",
        "business_catalog",
        "create_invitations",
        "invitation_workspace",
        "my_permissions",
        "assign_role",
        "manage_access",
        "develop_assistant",
      ].includes(name)
    )
      throw Error("access_denied");
    return [];
  }
  const actions = [tools[name]];
  if (name === "get_operations_stats" && args.invitationCodes && c.operationsStats?.labelTable)
    actions.push("knowledge", "history");
  if (name === "bind_invitation_labels") actions.push("detail", "statistics");
  if (
    name === "get_operations_stats" &&
    c.operationsDetailChatId &&
    (args.invitationCodes || !policy(c.access.file).routes[c.access.route].disabled?.includes("detail"))
  )
    actions.push("detail");
  if (
    name === "get_operations_stats" &&
    (args.presentation === "dashboard" || args.view || args.onboardingView || args.onboarding)
  )
    actions.push("pages");
  if (name === "save_history_assets" || name === "import_chat_sheet") actions.push("history");
  if (remote) {
    const actor = remotePrincipal(c, remote.subject);
    if (args.deliveryId) {
      if (historyTools.has(name)) {
        if (args.deliveryId !== remote.historyId) throw Error("wrong_request");
      } else {
        const envelope = inbox.get(args.deliveryId).envelope;
        if (envelope.schema !== "petwins.mcp.request.v1" || envelope.source.conversationId !== actor.actor)
          throw Error("wrong_request");
      }
    }
    for (const action of actions) requireRight(c.access.file, actor, action);
    return [{ actor, id: remote.id, remotePreview: true, message: { text: "" } }];
  }
  const events = context.events;
  if (
    !events?.length ||
    events.some(
      (e) =>
        (e.type !== inbox.eventType && !(c.bugGovernance?.queryRule && e.type === inbox.platform.queryType)) ||
        e.source !== c.access.source,
    )
  )
    throw Error("invalid_access_context");
  const ids = events.map((e) => JSON.parse(e.detail).deliveryId);
  if (args.deliveryId && !ids.includes(args.deliveryId)) throw Error("wrong_request");
  return events.map((event, n) => {
    const { source, message } = inbox.get(ids[n]).envelope;
    if (event.subject !== source.conversationId) throw Error("wrong_conversation");
    const actor = principal(c, source);
    for (const action of actions) requireRight(c.access.file, actor, action);
    return { actor, id: ids[n], message };
  });
}
export function accountTools(register, z, c, scope) {
  if (!c.access && !c.platform) return;
  if (!c.access) throw Error("access_denied");
  const response = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
  register(
    "my_permissions",
    "Read the authenticated sender's current role, identity reference and permissions for this conversation. Never infer authorization from names or messages.",
    {},
    () => {
      const events = scope(),
        r = events[0].actor;
      if (events.some((e) => e.actor.actor !== r.actor)) throw Error("mixed_request");
      const p = policy(c.access.file),
        v = decide(p, r, "self");
      return response({
        role: roles[v.role],
        subject: r.actor,
        permissions: p.routes[r.route].allow.filter((a) => {
          try {
            decide(p, r, a);
            return true;
          } catch {
            return false;
          }
        }),
      });
    },
    true,
  );
  if (c.access.direct)
    register(
      "assign_role",
      "Only in a private chat on the exact user command 授权 <subject> <中文角色>. Never grant superadmin.",
      { subject: z.string().regex(/^[a-f0-9]{64}$/), role: z.enum(["member", "operations", "developer", "admin"]) },
      ({ subject, role }) => {
        const events = scope();
        if (events.length !== 1 || events[0].message.text.trim() !== "授权 " + subject + " " + roles[role])
          throw Error("explicit_role_request_required");
        return response(
          assign(c.access.file, events[0].actor, subject, role, (before, after) => publishActors(c, before, after)),
        );
      },
      false,
    );
}

export function remotePrincipal(c, subject) {
  if (!c.access?.direct || !c.platform || c.allowedConversations?.length !== 1) throw Error("private_binding_required");
  const actor = principal(c, { conversationId: c.allowedConversations[0] });
  const state = policy(c.access.file);
  if (!state.routes[actor.route]?.direct || decide(state, actor, "chat").id !== subject) throw Error("access_denied");
  return actor;
}
