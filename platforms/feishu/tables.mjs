import { splitText, planTable, compactTable } from "@agent-autoloop/a2ui/tables";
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

// Reserve space for labels. Wide records keep their key pinned while scrolling through detail fields.
function columnWidths(columns) {
  const sizes = columns.map((c) => Math.max(8, Math.min(c.numeric ? 11 : 26, c.size + 3)));
  const sum = sizes.reduce((a, b) => a + b, 0);
  if (columns.length > 5 || sum > 75) return sizes.map((n) => Math.max(80, n * 8) + "px");
  let rest = 100;
  return sizes.map((n, i) => {
    const pct = i === sizes.length - 1 ? rest : Math.round((n * 100) / sum);
    rest -= pct;
    return pct + "%";
  });
}
function recordView(plan) {
  if (!plan.records.length) return plan;
  const rows = plan.records.map(({ key, index, count, row }) => [
    count === 1 ? key : key + "\n" + index + "/" + count,
    row
      .slice(1)
      .map((value, i) => plan.headers[i + 1] + "：" + value)
      .join("\n"),
  ]);
  // Stay inside the native row height and patch byte limits. Keep the original grid for long text.
  if (rows.some((row) => row[1].length > 250) || JSON.stringify(rows).length > JSON.stringify(plan.rows).length + 2600)
    return plan;
  return {
    columns: [
      { ...plan.columns[0], size: 9 },
      { name: "明细", size: 24, align: "left" },
    ],
    rows,
    pageSize: Math.min(plan.pageSize, 3),
  };
}
export function nativeTable(table, limit = 10) {
  const { columns, rows, pageSize } = recordView(compactTable(planTable(table, limit)));
  const widths = columnWidths(columns);
  return {
    tag: "table",
    page_size: pageSize,
    row_height: "auto",
    row_max_height: "999px",
    freeze_first_column: widths[0].endsWith("px"),
    header_style: { bold: true, background_style: "grey", lines: 4 },
    columns: columns.map(({ name, align }, index) => ({
      name: "col_" + index,
      display_name: name,
      data_type: "text",
      width: widths[index],
      horizontal_align: align,
    })),
    rows: rows.map((row) => Object.fromEntries(row.map((value, index) => ["col_" + index, value]))),
  };
}
