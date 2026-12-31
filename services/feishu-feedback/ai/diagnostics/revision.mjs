// Trusted benchmark harness only. Keep the checkout intact while substituting selected historical sources.
import { execFileSync } from "node:child_process";
import { join } from "node:path";

export function revisionPlugin(root, ref, files) {
  const keys = Object.keys(files);
  if (
    !/^[a-f0-9]{40}$/.test(ref) ||
    !keys.length ||
    keys.length > 16 ||
    new Set(Object.values(files)).size !== keys.length ||
    Object.values(files).some(
      (f) => !/^src\/(?:[\w.-]+\/)*[\w.-]+\.[jt]sx?$/.test(f) || f.split("/").some((x) => x === "." || x === ".."),
    )
  )
    throw Error("invalid revision");
  const snapshots = new Map();
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", timeout: 5000 });
  git("merge-base", "--is-ancestor", ref, "HEAD");
  for (const key of keys) {
    const name = files[key];
    snapshots.set(join(root, name), { key, code: git("show", ref + ":" + name) });
  }
  const applied = new Set();
  let enabled = new Set();
  return {
    plugin: {
      name: "diagnostic-revision",
      enforce: "pre",
      load(id) {
        const source = snapshots.get(id);
        if (source && enabled.has(source.key)) {
          applied.add(source.key);
          return source.code;
        }
      },
    },
    activate(server, active) {
      if (active.some((k) => !keys.includes(k))) throw Error("invalid switch");
      enabled = new Set(active);
      applied.clear();
      server.moduleGraph.invalidateAll();
    },
    verify() {
      if (applied.size !== enabled.size) throw Error("incomplete substitution");
    },
  };
}
