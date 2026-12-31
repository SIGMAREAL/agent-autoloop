// Serve only formats the browser can display without an active document.
const formats = new Map(
  Object.entries({
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    gif: "image/gif",
    avif: "image/avif",
    mp4: "video/mp4",
    m4v: "video/mp4",
    mov: "video/quicktime",
    webm: "video/webm",
  }),
);
export function mediaType(path) {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1];
  return formats.get(ext?.toLowerCase());
}

export const durationLabel = (seconds) =>
  Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
export const previewLimit = 9;
export const shareUrl = /^https:\/\/maozai-assets-api\.zhuyuxiang2xpi\.workers\.dev\/s\/[A-Za-z0-9_-]{43}$/;
