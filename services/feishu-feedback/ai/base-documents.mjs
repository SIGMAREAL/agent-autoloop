import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";

const token = (value, prefix = "") => {
  if (typeof value !== "string" || !new RegExp("^" + prefix + "[A-Za-z0-9]{5,128}$").test(value))
    throw new Error("document_cli_invalid_response");
  return value;
};
export const MAX_IMAGE = 10 * 1024 * 1024;

export async function captureBase(link, baseToken, invoke) {
  const root = "/open-apis/bitable/v1/apps/" + token(baseToken);
  const get = (path, params = {}) => invoke(["api", "GET", path, "--params", JSON.stringify(params)]);
  let partial = false;
  const pages = async (path, params, maximum) => {
    const items = [],
      seen = new Set();
    let cursor;
    do {
      const data = await get(path, {
        ...params,
        page_size: Math.min(100, maximum - items.length),
        ...(cursor ? { page_token: cursor } : {}),
      });
      if (!Array.isArray(data.items)) throw new Error("document_cli_invalid_response");
      items.push(...data.items.slice(0, maximum - items.length));
      if (!data.has_more) return items;
      if (items.length >= maximum) {
        partial = true;
        return items;
      }
      if (typeof data.page_token !== "string" || !data.page_token || seen.has(data.page_token))
        throw new Error("document_pagination_invalid");
      cursor = data.page_token;
      seen.add(cursor);
    } while (true);
  };
  const info = await get(root),
    all = await pages(root + "/tables", {}, 50);
  const tables = link.tableId ? all.filter((t) => t.table_id === link.tableId) : all;
  if (link.tableId && !tables.length) throw new Error("document_table_not_found");
  const text = [],
    images = [],
    attachments = [],
    summary = [];
  let remaining = 2000;
  for (const table of tables) {
    if (!remaining) {
      partial = true;
      break;
    }
    const tableId = token(table.table_id, "tbl"),
      path = root + "/tables/" + tableId;
    const fields = await pages(path + "/fields", {}, 500);
    const records = await pages(path + "/records", link.viewId ? { view_id: link.viewId } : {}, remaining);
    remaining -= records.length;
    summary.push({ tableId, name: table.name, records: records.length });
    text.push(JSON.stringify({ table: table.name, fields: fields.map((f) => ({ name: f.field_name, type: f.type })) }));
    for (const record of records) {
      const recordId = token(record.record_id, "rec"),
        values = { ...record.fields };
      for (const field of fields.filter((f) => f.type === 17)) {
        const cell = values[field.field_name];
        if (cell == null) continue;
        if (!Array.isArray(cell)) throw new Error("document_cli_invalid_response");
        values[field.field_name] = cell.map((a) => {
          const item = { name: a.name, mimeType: a.type, size: a.size };
          if (["image/png", "image/jpeg", "image/gif", "image/webp"].includes(a.type)) {
            const imageIndex = images.length;
            images.push({ imageIndex, table: table.name, recordId, field: field.field_name, ...item });
            attachments.push({
              tableId,
              recordId,
              fieldId: token(field.field_id, "fld"),
              fileToken: token(a.file_token),
              ...item,
            });
            item.imageIndex = imageIndex;
          }
          return item;
        });
      }
      text.push(JSON.stringify({ recordId, fields: values }));
    }
  }
  return {
    kind: "base",
    url: link.url,
    title: info.app?.name || "飞书多维表格",
    revision: info.app?.revision ?? null,
    text: text.join("\n"),
    tables: summary,
    images,
    coverage: link.viewId ? "shared_view_records" : link.tableId ? "shared_table_records" : "base_records",
    partial,
    ...(partial ? { incompleteReason: "base_read_limit_reached" } : {}),
    raw: { baseToken, attachments },
  };
}

export function imageBytes(path, directory) {
  const st = lstatSync(path);
  if (!st.isFile() || st.isSymbolicLink() || !realpathSync(path).startsWith(realpathSync(directory) + sep))
    throw new Error("unsafe_document_image_path");
  if (st.size > MAX_IMAGE || st.size < 4) throw new Error("invalid_document_image");
  const bytes = readFileSync(path);
  return checkedImage(bytes);
}

export function checkedImage(bytes) {
  if (bytes.length > MAX_IMAGE || bytes.length < 4) throw Error("invalid_document_image");
  const mimeType = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    ? "image/png"
    : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      ? "image/jpeg"
      : /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString())
        ? "image/gif"
        : bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP"
          ? "image/webp"
          : null;
  if (!mimeType) throw new Error("invalid_document_image");
  return { bytes, mimeType };
}

export async function downloadBaseImage(attachment, invoke, directory) {
  if (!Number.isSafeInteger(attachment.size) || attachment.size < 1 || attachment.size > MAX_IMAGE)
    throw new Error("document_image_too_large");
  const output = join(directory, "image");
  const extra = {
    bitablePerm: {
      tableId: attachment.tableId,
      attachments: { [attachment.fieldId]: { [attachment.recordId]: [attachment.fileToken] } },
    },
  };
  await invoke([
    "api",
    "GET",
    "/open-apis/drive/v1/medias/" + token(attachment.fileToken) + "/download",
    "--params",
    JSON.stringify({ extra: JSON.stringify(extra) }),
    "--output",
    output,
  ]);
  return imageBytes(output, directory);
}
