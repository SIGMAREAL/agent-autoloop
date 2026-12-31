import { mediaType } from "@maozai/a2ui";
export function describe(path, size, url) {
  const parts = path.split("/");
  const name = parts.pop();
  return {
    path,
    size,
    url,
    name,
    folder: parts[0] || "其他",
    directory: parts.join(" / "),
    kind: mediaType(name)?.split("/")[0] || "file",
    ext: name.includes(".") ? name.split(".").pop().toUpperCase() : "文件",
  };
}
const names = new Intl.Collator("zh-CN", { numeric: true });
function interleave(items) {
  const folders = new Map();
  for (const file of items) {
    if (!folders.has(file.folder)) folders.set(file.folder, []);
    folders.get(file.folder).push(file);
  }
  const result = [];
  for (let n = 0; n < items.length && folders.size; n++) {
    for (const [key, group] of folders) {
      result.push(group[n]);
      if (group.length === n + 1) folders.delete(key);
    }
  }
  return result;
}
export function browse(files, folder, search, kind, order) {
  const terms = search.trim().toLowerCase().split(/\s+/);
  const hits = files.filter(
    (f) =>
      (!folder || f.folder === folder) &&
      (kind === "all" || f.kind === kind) &&
      terms.every((t) => f.path.toLowerCase().includes(t)),
  );
  if (order === "name") return hits.sort((a, b) => names.compare(a.name, b.name));
  if (order === "size") return hits.sort((a, b) => b.size - a.size);
  const visuals = hits.filter((f) => f.kind !== "file");
  return [...interleave(visuals), ...hits.filter((f) => f.kind === "file")];
}
export const totalSize = (items) => items.reduce((sum, i) => sum + i.size, 0);
export function bytes(n) {
  if (n < 1000) return n + " B";
  const level = Math.min(3, Math.floor(Math.log10(n) / 3));
  return Number((n / 1000 ** level).toFixed(n < 10 * 1000 ** level ? 2 : 1)) + " " + ["B", "KB", "MB", "GB"][level];
}
