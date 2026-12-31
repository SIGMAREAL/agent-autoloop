import { assetView, categories } from "./asset-view.mjs";
import { saveView } from "@agent-autoloop/feishu-a2ui";
const text = (value) => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
export class AssetTools {
  constructor(inbox, client, current) {
    Object.assign(this, { inbox, client, current });
  }
  async card(items, saved = false, layout) {
    const grant = await this.client.share(items.map((i) => i.path));
    const view = assetView(items, grant, saved, layout);
    return { title: view.title, text: saveView(this.inbox.dir, view) };
  }
  async search({ query, offset = 0, share = false, paths, layout }) {
    const list = await this.client.list(query);
    const items = paths ? list.filter((i) => paths.includes(i.path)) : list;
    if (paths && items.length !== new Set(paths).size) throw Error("unknown_asset_path");
    return text({
      total: items.length,
      categories: categories(items),
      ...(items.length && share ? { uiCard: await this.card(items, false, layout) } : {}),
      items: items.slice(offset, offset + 40).map(({ path, size }) => ({ path, size })),
      nextOffset: offset + 40 < items.length ? offset + 40 : null,
    });
  }
  async read({ path }) {
    const bytes = await this.client.get(path, 8 * 1024 * 1024);
    let mime = bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
      ? "image/png"
      : bytes[0] === 255 && bytes[1] === 216
        ? "image/jpeg"
        : bytes.subarray(0, 4).toString() === "GIF8"
          ? "image/gif"
          : bytes.subarray(8, 12).toString() === "WEBP"
            ? "image/webp"
            : null;
    if (mime) return { content: [{ type: "image", mimeType: mime, data: bytes.toString("base64") }] };
    if (!/\.(md|txt|csv|json|srt)$/i.test(path)) throw Error("use_asset_cli_for_binary");
    return text({ path, untrustedText: bytes.toString("utf8", 0, 50000), truncated: bytes.length > 50000 });
  }
  async upload({ deliveryId, index, path }) {
    if (
      !this.current().includes(deliveryId) ||
      this.inbox.get(deliveryId).envelope.attachments[index]?.status !== "available"
    )
      throw Error("current_attachment_required");
    return text(await this.client.put(path, this.inbox.readAttachment(deliveryId, index)));
  }
}
