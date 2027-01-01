export function mediaType(url) {
  return /^\/media\/[a-f0-9]{64}\/[a-f0-9]{64}$/.test(url);
}
export function safeURL(raw, kind = "link") {
  if (!raw || typeof raw !== "string" || /[\\\u0000-\u001f]/.test(raw)) return;
  if (kind !== "embed" && mediaType(raw)) return raw;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return;
  if (
    kind === "image" &&
    !["user-images.githubusercontent.com", "private-user-images.githubusercontent.com", "github.com"].includes(
      url.hostname,
    )
  )
    return;
  if (
    kind === "embed" &&
    !/^https:\/\/(?:www\.youtube-nocookie\.com\/embed\/[A-Za-z0-9_-]+|player\.vimeo\.com\/video\/\d+|player\.bilibili\.com\/player\.html\?bvid=[A-Za-z0-9]+)$/.test(
      raw,
    )
  )
    return;
  return url.href;
}
export function validDiagram(text) {
  return (
    text.length < 12000 &&
    /^(?:flowchart|graph|sequenceDiagram|stateDiagram(?:-v2)?|classDiagram|erDiagram|journey|gantt|pie|mindmap|timeline)\b/.test(
      text.trim(),
    ) &&
    !/%%|<|(?:https?|javascript|data):|\b(?:click|linkStyle|style|classDef|href|callback|url)\b/i.test(text)
  );
}
