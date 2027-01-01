export function filterPulls(rows, filters, query) {
  const q = query.toLowerCase().trim();
  return rows.filter(
    (row) =>
      filters.every((v, i) => !v || (i === 5 ? row[i].slice(0, 10) : row[i]) === v) &&
      row.join(" ").toLowerCase().includes(q),
  );
}
export function pullUrl([repo, number]) {
  if (!/^[\w-]+\/[\w.-]+$/.test(repo) || [".", ".."].includes(repo.split("/")[1]) || !/^#[1-9]\d*$/.test(number))
    return null;
  return "https://github.com/" + repo + "/pull/" + number.slice(1);
}
