// Only old, operator-owned configurations without platform or grants retain implicit access.
export function granted(config, capability) {
  return (
    (config.platform === undefined && config.grants === undefined) ||
    (Array.isArray(config.grants) && config.grants.includes(capability))
  );
}
export function checkChannel(config, id) {
  if (
    (config.platform !== undefined && config.platform !== id) ||
    (config.eventType !== undefined && config.eventType !== id + ".feedback") ||
    !granted(config, "send") ||
    (config.progress && !granted(config, "progress"))
  )
    throw Error("platform_permission_denied");
}
