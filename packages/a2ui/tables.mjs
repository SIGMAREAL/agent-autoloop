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

export function splitText(text, emit) {
  const pending = [],
    lines = text.split(/\r?\n/);
  const flush = () => {
    if (pending.length) emit({ lines: pending.splice(0) });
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
    emit({ headers, separators, rows });
    i = end - 1;
  }
  flush();
}

// Only reshape complete rectangular comparisons. Never aggregate, impute, or join records by a guessed key.
const number = /^[+−-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?[%％]?$/;
const total = /^(?:(?:(?:本|当)?[日周月年期]|时段)?(?:去重)?(?:小计|合计|总计)|(?:sub)?total)$/iu;
const units = (s) => [...s].reduce((n, c) => n + (c.codePointAt(0) > 255 ? 2 : 1), 0);
function bands(rows) {
  const list = [];
  for (const row of rows) {
    if (!row[0] || list.at(-1)?.key !== row[0]) list.push({ key: row[0], items: [] });
    list.at(-1).items.push(row);
  }
  return list;
}
function rectangle(groups) {
  const labels = groups[0]?.items.map((row) => row[1]) ?? [];
  return (
    groups.length >= 2 &&
    labels.length >= 2 &&
    labels.length <= 10 &&
    labels.every(Boolean) &&
    new Set(labels).size === labels.length &&
    new Set(groups.map((g) => g.key)).size === groups.length &&
    groups.every((g) => g.key && g.items.length === labels.length && g.items.every((row, i) => row[1] === labels[i]))
  );
}
export function planTable({ headers, rows, separators = [] }, limit = 10) {
  const groups = bands(rows);
  const matrix =
    headers.length >= 3 &&
    rectangle(groups) &&
    rows.some((r) => !number.test(r[1])) &&
    rows.every((r) => r.slice(2).every((v) => number.test(v)));
  const labels = matrix ? groups[0].items.map((r) => r[1]) : [];
  const pivot = matrix && headers.length === 3 && labels.length <= 4 && labels.every((s) => units(s) <= 12);
  if (pivot) {
    headers = [headers[0] + " / " + headers[1] + " · " + headers[2], ...labels];
    rows = groups.map(({ key, items }) => [key, ...items.map((r) => r[2])]);
    separators = ["---", ...labels.map(() => "---:")];
  }
  const columns = headers.map((name, i) => {
    const values = rows.map((row) => row[i]);
    const numeric = values.length > 0 && values.every((v) => number.test(v));
    const sep = separators[i] ?? "";
    const align = sep.startsWith(":")
      ? sep.endsWith(":")
        ? "center"
        : "left"
      : numeric || sep.endsWith(":")
        ? "right"
        : "left";
    const size = values.reduce((n, v) => Math.max(n, units(v)), units(name));
    return { name, numeric, align, size };
  });
  const summary = rows.map((row) => total.test(row[0]) || (!pivot && total.test(row[1])));
  let pageSize = Math.min(rows.length, limit);
  if (!pivot && groups.length > 1 && groups.length !== rows.length) {
    const boundaries = new Set();
    let end = 0;
    for (const group of groups) {
      end += group.items.length;
      boundaries.add(end);
    }
    for (let n = Math.min(rows.length, 10); n >= 2; n--) {
      if (n > limit && (!matrix || n !== labels.length)) continue;
      let i = n;
      while (i < rows.length && boundaries.has(i)) i += n;
      if (i >= rows.length) {
        pageSize = n;
        break;
      }
    }
  }
  const totals = labels.filter((label) => total.test(label));
  const compact = matrix && !pivot && totals.length === 1 && headers.length >= 4;
  const grouped = matrix && !pivot ? groups : [];
  // A native page has a fixed length. Repeated categorical keys need an explicit position on continuation pages.
  const records = [];
  if (!compact && columns.length > 5 && !columns[0].numeric && groups.every((g) => g.key)) {
    const counts = new Map(),
      seen = new Map();
    for (const { key, items } of groups) counts.set(key, (counts.get(key) ?? 0) + items.length);
    if (counts.size < rows.length)
      for (const row of rows) {
        const key = row[0],
          index = (seen.get(key) ?? 0) + 1;
        seen.set(key, index);
        records.push({ key, index, count: counts.get(key), row });
      }
  }
  return { headers, columns, rows, pageSize, summary, grouped, compact, pivot, records };
}

export function compactTable(plan) {
  if (!plan.compact) return plan;
  const [first, second, ...measures] = plan.columns;
  const columns = [{ name: first.name + " / " + second.name, align: "left", numeric: false, size: 14 }, ...measures];
  const rows = plan.grouped.flatMap(({ key, items }) => {
    const main = items.find((r) => total.test(r[1]));
    return [
      [key + " " + main[1], ...main.slice(2)],
      ...items.filter((r) => r !== main).map((r) => ["　" + r[1], ...r.slice(2)]),
    ];
  });
  const summary = rows.map((_, i) => i % plan.grouped[0].items.length === 0);
  return { ...plan, columns, rows, summary, headers: columns.map((c) => c.name) };
}
