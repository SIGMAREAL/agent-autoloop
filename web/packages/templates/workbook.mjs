import { downloadZip } from "client-zip";
const xml = (s) =>
  String(s ?? "")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
export function workbook(data) {
  const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    sheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const relationships = (type, target) =>
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${office}/${type}" Target="${target}"/></Relationships>`;
  const files = {
    "[Content_Types].xml":
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    "_rels/.rels": relationships("officeDocument", "xl/workbook.xml"),
    "xl/workbook.xml": `<workbook xmlns="${sheet}" xmlns:r="${office}"><sheets><sheet name="明细" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": relationships("worksheet", "worksheets/sheet1.xml"),
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${sheet}"><cols><col min="1" max="${data[0].length}" width="24" customWidth="1"/></cols><sheetData>${data.map((row) => "<row>" + row.map((v) => (typeof v === "number" && Number.isFinite(v) ? `<c><v>${v}</v></c>` : `<c t="inlineStr"><is><t xml:space="preserve">${xml(v)}</t></is></c>`)).join("") + "</row>").join("")}</sheetData></worksheet>`,
  };
  return downloadZip(Object.entries(files).map(([name, input]) => ({ name, input }))).blob();
}
export async function download(name, rows) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(await workbook(rows));
  a.download = name + ".xlsx";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
