import { splitText } from "@agent-autoloop/a2ui/tables";
export function renderReportText(text, textSize, takeTable) {
  const elements = [];
  const plain = (content) => ({ tag: "div", text: { tag: "plain_text", content, text_size: textSize } });
  const renderLines = (pending) => {
    const content = pending.join("\n");
    if (content.trim()) {
      // Enable only trusted formatting. Preserve literal HTML, addresses, code and arbitrary links as plain text.
      if (
        textSize !== "normal" ||
        !/(^#{1,4} |^[-*] |\*\*[^*]+\*\*)/m.test(content) ||
        /\x60\x60\x60|~~~/u.test(content)
      )
        elements.push(plain(content));
      else {
        const chunks = [];
        for (const line of pending) {
          const safe = !/[<>@\[\]\\\x60]|(?:https?|mailto|ftp):|www\./iu.test(line);
          const formatted = safe
            ? line.replace(/^#{1,4}\s+(.+)$/, (_, h) => "**" + h.replaceAll("**", "") + "**").replace(/^[-*] /, "• ")
            : line;
          if (chunks.at(-1)?.safe === safe) chunks.at(-1).lines.push(formatted);
          else chunks.push({ safe, lines: [formatted] });
        }
        if (chunks.length > 12) elements.push(plain(content));
        else
          for (const chunk of chunks) {
            const value = chunk.lines.join("\n").trim();
            if (value) elements.push(chunk.safe ? { tag: "markdown", content: value } : plain(value));
          }
      }
    }
  };
  splitText(text, (part) => {
    if (part.lines) {
      renderLines(part.lines);
      return;
    }
    const { headers, separators, rows } = part;
    if (headers.length <= 50 && takeTable()) {
      elements.push(nativeTable({ headers, separators, rows }));
    } else {
      // Feishu caps tables per card and columns per table; preserve every value as labelled rows past those limits.
      elements.push(
        plain(rows.map((row) => row.map((value, index) => `${headers[index]}：${value}`).join("；")).join("\n")),
      );
    }
  });
  return elements.length ? elements : [plain(text)];
}

export function nativeTable({ headers, separators, rows }, pageSize = 10) {
  return {
    tag: "table",
    page_size: Math.min(rows.length, pageSize),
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
  };
}
