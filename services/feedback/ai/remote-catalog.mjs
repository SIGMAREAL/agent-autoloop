// Some clients import each property separately. Resolve local pointers while keeping the
// original Zod validation and permissions at execution time.
export function catalog(tools) {
  return tools.map(({ name, title, description, inputSchema, annotations, _meta }) => {
    function inline(value, depth = 0) {
      if (depth > 32) throw Error("recursive_schema");
      if (!value || typeof value !== "object") return value;
      if (Array.isArray(value)) return value.map((x) => inline(x, depth + 1));
      if (value.$ref) {
        if (!value.$ref.startsWith("#/")) throw Error("external_reference");
        const resolved = value.$ref
          .slice(2)
          .split("/")
          .reduce((obj, k) => (Object.hasOwn(obj, k) ? obj[k] : null), inputSchema);
        if (!resolved) throw Error("invalid_reference");
        return inline(resolved, depth + 1);
      }
      return Object.fromEntries(
        Object.entries(value)
          .filter(([k, v]) => k !== "$schema" && !(k === "pattern" && /\\(?:p\{|x)/.test(v)))
          .map(([k, x]) => [k, inline(x, depth + 1)]),
      );
    }
    return { name, title, description, inputSchema: inline(inputSchema), annotations, ...(_meta ? { _meta } : {}) };
  });
}
