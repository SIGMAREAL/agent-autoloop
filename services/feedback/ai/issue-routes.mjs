// A classifier selects a configured area. Never accept a repository, URL or actor from a message.
export function destinations(config) {
  const map = { product: config.repo, ...config.issueRoutes };
  if (
    map.product !== config.repo ||
    Object.entries(map).some(
      ([key, value]) =>
        !/^([a-z][a-z0-9_]{0,31})$/.test(key) ||
        typeof value !== "string" ||
        !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(value),
    )
  )
    throw Error("invalid_repository");
  return map;
}
export function owner(db, config, id, key, area) {
  const routes = destinations(config);
  if (area !== undefined && !Object.hasOwn(routes, area)) throw Error("invalid_feedback_area");
  const prev =
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='issue_routes'").get() &&
    db.prepare("SELECT area,repo FROM issue_routes WHERE delivery=? AND action=?").get(id, key ?? "");
  if (prev) {
    if (!Object.hasOwn(routes, prev.area) || routes[prev.area] !== prev.repo || (area && area !== prev.area))
      throw Error("feedback_route_changed");
    return prev.repo;
  }
  return routes[area ?? "product"];
}
export function bindOwner(inbox, config, id, key, area) {
  const row = inbox.scope(id, key).row;
  const repo = owner(inbox.db, config, id, key, area);
  if (!config.issueRoutes) return repo;
  if (!area) throw Error("feedback_area_required");
  if ((row.searched || row.creationState || row.decision) && owner(inbox.db, config, id, key) !== repo)
    throw Error("feedback_route_changed");
  inbox.db.prepare("INSERT OR IGNORE INTO issue_routes VALUES(?,?,?,?)").run(id, key ?? "", area, repo);
  return owner(inbox.db, config, id, key, area);
}
