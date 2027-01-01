import { loadPlan } from "../../../packages/a2ui/pages.mjs";
import { operationResult } from "../../../platforms/core/interaction.mjs";
import { openControl, controlRequest } from "./controls.mjs";
import { attachment, pass, requestIdentity } from "./operation-scope.mjs";

function canonical(_, v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return v;
  return Object.fromEntries(
    Object.keys(v)
      .sort()
      .map((k) => [k, v[k]]),
  );
}
export function remoteOperations(register, z, c, remote) {
  const binding = attachment(remote);
  const id = z.string().regex(/^[a-f0-9]{64}$/);
  async function read(args, events, action = false) {
    const plan = loadPlan(c.viewStore, args.id);
    if (plan.source !== "control" || plan.grant !== binding.grant || plan.thread !== binding.thread)
      throw Error("access_denied");
    if (!remote.thread && !action) throw Error("access_denied");
    const edits = action && ["confirm", "cancel"].includes(args.op) ? { op: args.op, rev: args.rev } : null;
    const item = await controlRequest(
      c,
      events[0].actor,
      args.id,
      edits,
      remote.thread ? {} : { expectedRev: args.rev },
    );
    if (action && args.op === "open") {
      if (item.rev !== args.rev) throw Error("stale_control");
      return { content: [{ type: "text", text: "打开详情" }], _meta: { launch: pass(c.viewStore, item.id, "launch") } };
    }
    return operationResult(item);
  }
  register("operation_status", "Read the latest result.", { id }, (args, _, events) => read(args, events), true);
  register(
    "operate",
    "Only the private user interface may invoke this control.",
    { id, rev: z.string().regex(/^[a-f0-9]{32}$/), op: z.enum(["confirm", "cancel", "open", "refresh"]) },
    (args, _, events) => read(args, events, true),
    false,
  );
  return async (cfg, inbox, event, kind, args) => {
    const input = JSON.parse(JSON.stringify(args, canonical));
    const { k, request } = requestIdentity(cfg.viewStore, remote, kind, input);
    const item = await openControl(cfg, { ...event, id: request, binding, requestRef: k }, kind, input);
    const result = operationResult(item);
    if (kind === "access" && item.matrix && !item.preview) {
      result.content.push({
        type: "text",
        text: [...item.matrix.groups, ...item.matrix.members].map((entry) => entry.name + "  " + entry.id).join("\n"),
      });
    }
    return result;
  };
}
