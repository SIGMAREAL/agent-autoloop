// Keep cells as plain text: a report must not turn model output into mentions, links or executable markup.
function cells(line) {
  if (/^(?: {4}|\t)/.test(line)) return null;
  const text = line.trim(),
    result = [];
  let cell = "",
    separators = 0,
    lastSeparator = -1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\" && ["|", "\\"].includes(text[i + 1])) {
      cell += text[++i];
    } else if (c === "|") {
      result.push(cell.trim());
      cell = "";
      separators++;
      lastSeparator = i;
    } else cell += c;
  }
  if (!separators) return null;
  result.push(cell.trim());
  if (text.startsWith("|")) result.shift();
  if (lastSeparator === text.length - 1) result.pop();
  return result;
}

export function renderReportText(text, textSize, takeTable) {
  const elements = [],
    pending = [],
    lines = text.split(/\r?\n/);
  const plain = (content) => ({ tag: "div", text: { tag: "plain_text", content, text_size: textSize } });
  const flush = () => {
    const content = pending.join("\n");
    if (content.trim()) elements.push(plain(content));
    pending.length = 0;
  };
  let fence;
  for (let i = 0; i < lines.length; i++) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(lines[i]);
    if (fence) {
      pending.push(lines[i]);
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim())
        fence = undefined;
      continue;
    }
    if (marker) {
      fence = marker[1];
      pending.push(lines[i]);
      continue;
    }
    const headers = cells(lines[i]),
      separators = cells(lines[i + 1] || "");
    if (!headers?.length || separators?.length !== headers.length || !separators.every((c) => /^:?-{3,}:?$/.test(c))) {
      pending.push(lines[i]);
      continue;
    }
    const rows = [];
    let end = i + 2;
    for (; end < lines.length; end++) {
      const row = cells(lines[end]);
      if (!row || row.length > headers.length) break;
      rows.push(headers.map((_, index) => row[index] ?? ""));
    }
    if (!rows.length) {
      pending.push(lines[i]);
      continue;
    }
    flush();
    if (headers.length <= 50 && takeTable()) {
      elements.push({
        tag: "table",
        page_size: Math.min(rows.length, 10),
        row_height: "auto",
        header_style: { bold: true, background_style: "grey", lines: 3 },
        columns: headers.map((header, index) => ({
          name: `col_${index}`,
          display_name: header,
          data_type: "text",
          width: "auto",
          horizontal_align: separators[index].endsWith(":")
            ? separators[index].startsWith(":")
              ? "center"
              : "right"
            : "left",
        })),
        rows: rows.map((row) => Object.fromEntries(row.map((value, index) => [`col_${index}`, value]))),
      });
    } else {
      // Feishu caps tables per card and columns per table; preserve every value as labelled rows past those limits.
      elements.push(
        plain(rows.map((row) => row.map((value, index) => `${headers[index]}：${value}`).join("；")).join("\n")),
      );
    }
    i = end - 1;
  }
  flush();
  return elements.length ? elements : [plain(text)];
}
