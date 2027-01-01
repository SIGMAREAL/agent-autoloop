import { splitText, planTable, compactTable } from "@agent-autoloop/a2ui/tables";
export function renderReportText(text, textSize, takeTable, preview) {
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
    if (preview) {
      const block = preview(part);
      if (block && takeTable()) elements.push(block);
    } else if (headers.length <= 50 && takeTable()) {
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
// A full date plus the subtotal label can overflow a multiline cell by one space.
// Format only the Feishu display copy. Group identity and the full web/export values stay intact.
function calendarLabels(plan) {
  if (!plan.compact) return plan;
  const dates = plan.grouped.map(({ key }) => /^(\d{4})-(\d{2})-(\d{2})$/.exec(key));
  if (dates.some((date) => !date)) return plan;
  const year = dates[0][1];
  const sameYear = dates.every((date) => date[1] === year);
  const columns = [...plan.columns];
  if (sameYear) columns[0] = { ...columns[0], name: columns[0].name + "\n" + year + "年" };
  let index = 0;
  const rows = plan.rows.map((row, i) => {
    if (!plan.summary[i]) return row;
    const [key, , month, day] = dates[index++];
    const label = sameYear ? month + "月" + day + "日 " : key;
    return [label + row[0].slice(key.length + 1), ...row.slice(1)];
  });
  return { ...plan, columns, rows };
}

export function nativeTable(table, limit = 10) {
  const original = compactTable(planTable(table, limit));
  const plan = calendarLabels(original);
  // For explicitly inline replies only stack short, complete groups. A wrapped cell could misalign the measures.
  if (
    plan.compact &&
    plan.rows.length > limit &&
    plan.grouped.length <= limit &&
    plan.columns.length <= 4 &&
    plan.grouped[0].items.length <= 4 &&
    plan.rows.every((row) =>
      row.every(
        (s, i) => Array.from(s).reduce((n, c) => n + (c.codePointAt(0) > 255 ? 2 : 1), 0) <= (i === 0 ? 14 : 7),
      ),
    )
  ) {
    const count = plan.grouped[0].items.length;
    const groups = plan.grouped.map((_, i) =>
      plan.columns.map((_, j) =>
        plan.rows
          .slice(i * count, (i + 1) * count)
          .map((row) => row[j])
          .join("\n"),
      ),
    );
    return grid(plan.columns, groups, groups.length);
  }
  const { columns, rows, pageSize } = recordView(original);
  return grid(columns, rows, pageSize);
}

// The original table is already stored in a conversation-scoped document.
// Never derive a subtotal from overlapping categories or promote a partial row to a total.
export function tablePreview() {
  let remaining = 8,
    count = 0,
    shown = 0,
    tables = 0,
    summarized = false,
    clipped = false;
  return {
    take(part) {
      const plan = planTable(part);
      count += part.rows.length;
      if (++tables > 5 || !remaining) {
        clipped = true;
        return;
      }
      let { columns, rows } = plan;
      if (plan.compact && rows.length > remaining) {
        const compact = compactTable(plan);
        rows = compact.rows
          .filter((_, i) => compact.summary[i])
          .map((row, i) => [plan.grouped[i].key, ...row.slice(1)]);
        columns = [columns[0], ...columns.slice(2)];
        summarized = true;
      }
      const wide = columns.length > 4 || columnWidths(columns)[0].endsWith("px");
      if (wide || rows.length > remaining) {
        clipped = true;
        rows = rows.slice(0, Math.min(remaining, 5));
        if (wide) columns = columns.slice(0, 3);
      }
      shown += rows.length;
      remaining -= rows.length;
      return grid(
        columns,
        rows.map((row) => row.slice(0, columns.length)),
        rows.length,
      );
    },
    label(fallback) {
      if (!summarized && !clipped) return fallback;
      const hint = tables > 1 ? "预览" : summarized ? "分组合计" : "前 " + shown + " 行";
      return hint + " · 查看完整表格（" + count + " 行）";
    },
  };
}
function grid(columns, rows, pageSize) {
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
