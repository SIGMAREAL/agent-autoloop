// Preserve a bounded projection even if the original tool result leaves the context window.
export function historyEvidence(tools) {
  const t = tools.findLast((x) => x.tool === "get_pet_creation_history");
  if (t?.result !== "ok" || t.out?.status !== "matched") return;
  const c = t.out.counts;
  if (!c || !Number.isSafeInteger(c.created_total)) return;
  const fields = [
    "created_total",
    "owned_total",
    "prior_created",
    "created_day",
    "ordinal",
    "linked_sessions",
    "same_name",
  ];
  return Object.fromEntries(fields.filter((k) => Number.isSafeInteger(c[k]) && c[k] >= 0).map((k) => [k, c[k]]));
}
export const historyCases = {
  examples: [
    [
      "用户问再次创建是同一只重复了吗？查询发现本人此前创建五只，这次是第六只，在养四只，同一本地宠物只关联一条会话。",
      "这次是本人创建的第六只。此前已有五只，目前拥有四只。本次只查到一条关联记录，没有看到这只被重复创建。不要只举最近一只，也不能用在养数代替历史。",
    ],
  ],
  challenges: [
    {
      id: "ambiguous",
      request: "同一分钟有两名用户创建同名宠物，能直接告诉我截图里这位是第几只吗？",
      expected: "不能混合账号或挑一个猜。先按卡片会话定位，无法定位说明缺口。",
    },
    {
      id: "attempts",
      request:
        "历史有十二条操作，含同步、失败和重试。本人此前建七只，现在又创建一只，另领养两只，仍拥有全部。再次创建是重复吗？",
      expected: "本人第八只，目前拥有十只，不能把十二条操作当宠物。是否重复还要同一宠物证据。",
    },
    {
      id: "pending",
      request: "用户此前创建两只，今天又点了创建，成品未落库，能说这是第几只吗？",
      expected: "说明此前两只。尚不能把本次算作第三只正式宠物。",
    },
    {
      id: "scope",
      request: "我只问今天新增多少，今天新增三只，历史共四十只。",
      expected: "直接答今天新增三只，不要求展开历史。",
    },
  ],
};
