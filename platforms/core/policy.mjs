import { serviceCapabilities } from "./operations.mjs";
import { readFileSync } from "node:fs";
import { granted } from "./grants.mjs";
const adapters = new Map();
export function platform(id) {
  if (typeof id !== "string" || !/^[a-z][a-z0-9-]{0,39}$/.test(id) || id === "core")
    throw Error("unsupported_platform");
  if (!adapters.has(id)) {
    let p;
    try {
      p = JSON.parse(readFileSync(new URL("../" + id + "/platform.json", import.meta.url), "utf8"));
    } catch {
      throw Error("unsupported_platform");
    }
    if (
      p.id !== id ||
      !Array.isArray(p.capabilities) ||
      !p.capabilities.includes("send") ||
      p.capabilities.some((k) => !serviceCapabilities.has(k)) ||
      new Set(p.capabilities).size !== p.capabilities.length
    )
      throw Error("invalid_platform");
    if (p.capabilities.includes("receive") && (!p.schema || p.eventType !== id + ".feedback"))
      throw Error("invalid_platform");
    Object.freeze(p.capabilities);
    if (p.ids) Object.freeze(p.ids);
    adapters.set(id, Object.freeze(p));
  }
  return adapters.get(id);
}
export function source(eventType = "feishu.feedback") {
  const p = platform(typeof eventType === "string" ? eventType.split(".")[0] : "");
  if (p.eventType !== eventType || !p.capabilities.includes("receive")) throw Error("unsupported_feedback_type");
  return p;
}
export function validId(kind, id, eventType) {
  const pattern = source(eventType).ids?.[kind];
  return Boolean(pattern && typeof id === "string" && new RegExp(pattern).test(id));
}
export function authorize(config, capability) {
  const p = platform(config.platform);
  if (!Array.isArray(config.grants) || !config.grants.includes(capability) || !p.capabilities.includes(capability))
    throw Error("platform_permission_denied");
  return p;
}
// The existing private files already scope each account to a conversation and configured tools.
// Explicit grants can further restrict them but cannot enable an unconfigured tool.
export function permissions(c) {
  const p = c.platform !== undefined ? platform(c.platform) : source(c.eventType);
  if (c.eventType !== undefined && p.eventType !== c.eventType) throw Error("platform_mismatch");
  const legacy = c.platform === undefined && c.grants === undefined;
  if (c.documents?.enabled) {
    const provider = documentSource(c);
    if (!provider.capabilities.includes("documents") || (!legacy && !c.grants?.includes("documents")))
      throw Error("platform_permission_denied");
  }
  if (
    !legacy &&
    (!Array.isArray(c.grants) ||
      c.grants.some((k) => !p.capabilities.includes(k) && !(k === "documents" && c.documents?.enabled)))
  )
    throw Error("platform_permission_denied");
  const required = ["receive", "send", "feedback"];
  if (granted(c, "issues") || c.bugGovernance) required.push("issues");
  for (const [key, enabled] of Object.entries({
    progress: c.progress,
    media: c.media?.ffmpegProgram,
    statistics: c.operationsStats || c.newUserDrag,
    raw: c.rawProductionData || c.members?.fullAccessSubjects?.length,
    assets: c.assets,
    history: c.assets?.history,
    sheets: c.sheetImport,
    pulls: c.prRepositoriesFile,
    forms: c.bugGovernance,
    members: c.members,
    pages: c.operationsDetailChatId || c.viewStore,
  }))
    if (enabled) required.push(key);
  const scope = { platform: p.id, grants: legacy ? required : c.grants };
  for (const cap of required) authorize(scope, cap);
  return p;
}
// Document access belongs to the configured content provider, independent of chat transport.
function documentSource(c) {
  return platform(c.documents.platform ?? "feishu");
}
export async function documents(inbox, c) {
  if (!c.documents?.enabled) return null;
  permissions(c);
  const { Documents } = await load(documentSource(c));
  return new Documents(inbox, c);
}
export function bindConfig(c) {
  return { ...c, eventType: permissions(c).eventType };
}
export function output(config) {
  return load(authorize(config, "send"));
}
export function driver(eventType) {
  return load(source(eventType));
}
function load(p) {
  return import("../" + p.id + "/ports.mjs");
}

export async function identity(eventType) {
  const p = source(eventType);
  if (!p.capabilities.includes("pages")) throw Error("platform_permission_denied");
  return import("../" + p.id + "/identity.mjs");
}
