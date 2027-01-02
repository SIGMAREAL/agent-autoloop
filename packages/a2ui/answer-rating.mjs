// Stable response codes are shared by every authenticated answer surface.
export const ratings = { good: "有帮助", partial: "部分解决", miss: "没解决" };
export const quickReasons = {
  clear: "讲得清楚",
  useful: "能直接用",
  evidence: "证据充分",
  unclear: "看不懂",
  root: "没查到根因",
  wrong: "结论有误",
  missing: "缺少细节",
  scope: "答非所问",
  slow: "回复太慢",
};
export const optionsFor = {
  good: ["clear", "useful", "evidence"],
  partial: ["missing", "root", "unclear", "slow"],
  miss: ["scope", "wrong", "root", "unclear", "missing", "slow"],
};
