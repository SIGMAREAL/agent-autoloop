import React, { useState } from "react";
import { Input } from "@cloudflare/kumo/components/input";
import { Button } from "@cloudflare/kumo/components/button";
import { Badge } from "@cloudflare/kumo/components/badge";
import { DataGrid } from "./table.jsx";
import { filterPulls, pullUrl } from "./pulls.mjs";

export function Pulls({ data: { rows, badges } }) {
  const [filters, set] = useState([]),
    [query, search] = useState(""),
    [limit, show] = useState(50);
  const hits = filterPulls(rows, filters, query);
  const select = (i, name) => {
    const values = [...new Set(rows.map((row) => (i === 5 ? row[i].slice(0, 10) : row[i])))];
    return (
      <select
        aria-label={name}
        value={filters[i] || ""}
        onChange={(event) => {
          const next = filters.slice();
          next[i] = event.target.value;
          set(next);
          show(50);
        }}
      >
        <option value="">全部{name}</option>
        {values.map((v) => (
          <option key={v} value={v}>
            {v}
          </option>
        ))}
      </select>
    );
  };
  return (
    <div className="doc-stack pull-list">
      <div className="pull-filters">
        <Input
          aria-label="搜索开发动态"
          placeholder="搜标题、编号或作者"
          value={query}
          onChange={(event) => {
            search(event.target.value);
            show(50);
          }}
        />
        {select(0, "仓库")}
        {select(2, "作者")}
        {select(4, "状态")}
        {select(5, "日期")}
        <Button
          variant="outline"
          onClick={() => {
            search("");
            set([]);
            show(50);
          }}
        >
          重置
        </Button>
      </div>
      <span className="soft" role="status">
        {hits.length
          ? hits.length + " 个 PR · " + new Set(hits.map((row) => row[0])).size + " 个仓库 · 上海时间"
          : "没有匹配的 PR"}
      </span>
      {hits.length > 0 && (
        <DataGrid
          label="开发动态"
          dense
          columns={["PR", "仓库", "作者", "内容", "状态", "创建时间"].map((name, i) => ({
            name,
            width: ["8%", "15%", "15%", "39%", "9%", "14%"][i],
          }))}
          rows={hits.slice(0, limit).map((row) => {
            const [repo, no, author, title, status, created, updated] = row;
            const link = (text) => (
              <a href={pullUrl(row)} className="pull-link" target="_blank" rel="noopener noreferrer">
                {text}
              </a>
            );
            return {
              id: repo + no,
              cells: [
                link(no),
                <span title={repo}>{badges[repo] || repo}</span>,
                <span className="pull-author">
                  <b aria-hidden="true">{author.slice(0, 1).toUpperCase()}</b>
                  {author}
                </span>,
                link(title),
                <Badge variant="secondary">{status}</Badge>,
                <span title={"更新于 " + updated}>{created.slice(5)}</span>,
              ],
            };
          })}
        />
      )}
      {hits.length > limit && (
        <Button variant="outline" onClick={() => show(limit + 50)}>
          显示更多
        </Button>
      )}
    </div>
  );
}
