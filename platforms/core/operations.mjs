// Bearer capabilities are resource-bound service grants, never human roles.
const assets = new Map([
  ["GET /v1/status", "assets"],
  ["GET /v1/assets", "assets"],
  ["GET /v1/asset", "assets"],
  ["HEAD /v1/asset", "assets"],
  ["PUT /v1/asset", "assets"],
  ["POST /v1/shares", "share"],
  ["PUT /v1/devices", "provision"],
]);
export function assetPermission(method, path, principal) {
  const action = assets.get(method + " " + path);
  return (
    !!action &&
    (principal === "binder"
      ? action === "provision"
      : principal === "bot"
        ? ["assets", "share"].includes(action)
        : principal === "key" && action === "assets")
  );
}
export const serviceCapabilities = new Set([
  "send",
  "receive",
  "feedback",
  "issues",
  "pulls",
  "media",
  "statistics",
  "raw",
  "assets",
  "history",
  "documents",
  "sheets",
  "forms",
  "progress",
  "members",
  "pages",
  "receipts",
  "actor",
]);
