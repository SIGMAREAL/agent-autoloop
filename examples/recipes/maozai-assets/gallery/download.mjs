import { downloadZip } from "client-zip";
import { totalSize } from "./catalog.mjs";
function save(url, name) {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}
export async function download(items, signal, update) {
  if (items.length === 1) return save(items[0].url, items[0].name);
  const name = "猫在素材库-" + items.length + "项.zip";
  // Stream large selections directly to disk where supported, without a server-side copy.
  const handle =
    totalSize(items) > 100_000_000 && window.showSaveFilePicker
      ? await window.showSaveFilePicker({
          suggestedName: name,
          types: [{ description: "ZIP", accept: { "application/zip": [".zip"] } }],
        })
      : null;
  async function* entries() {
    for (const [index, item] of items.entries()) {
      update(index + 1);
      const response = await fetch(item.url, { signal });
      if (!response.ok || Number(response.headers.get("content-length")) !== item.size) throw Error("download_failed");
      yield { name: item.path, input: response.body, size: item.size };
    }
  }
  const zip = downloadZip(entries());
  if (handle) return zip.body.pipeTo(await handle.createWritable(), { signal });
  const file = await zip.blob();
  signal.throwIfAborted();
  const url = URL.createObjectURL(file);
  save(url, name);
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
