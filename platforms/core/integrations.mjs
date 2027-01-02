// A channel is the authenticated caller. The integration owns the operation.
// Preserve wire names for installed MCP clients and historical receipts.
export function registry(groups) {
  const entries = Object.create(null);
  for (const [platform, operations] of Object.entries(groups)) {
    for (const [name, right] of Object.entries(operations)) {
      if (entries[name] || !right || !platform || !/^[a-z][a-z_0-9]*$/.test(name)) throw Error("invalid_capability");
      entries[name] = Object.freeze({ platform, name, right, id: platform + "." + name });
    }
  }
  return Object.freeze(entries);
}
export const integrations = registry({
  petwins: {
    create_invitations: "invite",
    invitation_workspace: "invite",
    get_new_user_drag_report: "detail",
    get_operations_stats: "statistics",
    get_pet_creation_history: "raw",
    query_production_data: "raw",
    business_catalog: "business",
    business_operation: "business",
    bind_invitation_labels: "labels",
  },
  github: {
    find_issues: "issues",
    read_issue: "issues",
    create_issue: "issues",
    list_pull_requests: "pulls",
  },
  assets: {
    search_assets: "assets",
    read_asset: "assets",
    save_asset: "assets",
    save_history_assets: "assets",
  },
  feishu: {
    find_evidence: "knowledge",
    read_table: "knowledge",
    maintain_table: "maintain",
    import_chat_sheet: "sheets",
    read_shared_document: "documents",
    read_shared_document_image: "documents",
  },
  conversation: {
    search_chat_history: "history",
    read_history_image: "history",
    read_video_frames: "media",
    read_context: "chat",
    read_request: "chat",
    read_feedback: "chat",
  },
  access: {
    my_permissions: "self",
    assign_role: "roles",
    manage_access: "configuration",
  },
  reports: {
    show_component_library: "pages",
    compose_answer: "pages",
  },
  integrations: {
    service_query: "chat",
    service_change: "pages",
  },
  assistant: {
    list_integrations: "chat",
    open_request: "chat",
    operation_status: "pages",
    pair_browser: "pages",
    operate: "pages",
    reply_settings: "self",
    record_decision: "chat",
    plan_actions: "chat",
    inspect_bug: "bugs",
    prepare_bug: "bugs",
    develop_assistant: "develop",
  },
});
export const tools = Object.freeze(
  Object.fromEntries(Object.values(integrations).map(({ name, right }) => [name, right])),
);
export function capability(name) {
  const item = integrations[name];
  if (!item) throw Error("unregistered_tool");
  return item;
}
export const jobs = registry({
  github: { pr: "pulls" },
  petwins: { creation: "notify" },
  wecom: { wecom: "notify" },
  ithaca: { ithaca: "notify" },
  assistant: { review: "review", report: "notify", bugs: "bugs" },
});
export function resourceIndex(groups) {
  const index = new Map();
  for (const [name, p] of Object.entries(groups))
    for (const [key, resource] of Object.entries(p.resources)) {
      const id = name + "." + key;
      if (index.has(id) || !resource.right) throw Error("invalid_resource");
      index.set(id, { name, p, resource });
    }
  return index;
}
export function actionIndex(platform, catalog) {
  const index = new Map();
  for (const row of catalog) {
    if (!/^[\w.-]+$/.test(row.action) || index.has(row.action)) throw Error("invalid_service_action");
    index.set(row.action, { ...row, capability: platform + "." + row.action });
  }
  return index;
}
// Private job operations are never listed as model-callable tools.
export const internal = Object.freeze({
  "conversation.feedback": "bugs",
  "petwins.creation.timeline": "bugs",
  "github.release": "bugs",
  "posthog.transitions": "bugs",
  "cloudflare.r2.upload": "bugs",
});
export function permitted(entries, check) {
  return entries.filter((entry) => {
    try {
      check(entry.right);
      return true;
    } catch {
      return false;
    }
  });
}
