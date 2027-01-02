// Only fixed, non-identifying drafts may cross from a private notice to an issue form.
function draft(title, body) {
  const query = new URLSearchParams({
    title: "[宠物创建] " + title,
    body: "现象\n" + body + "\n\n复现步骤与预期结果（提交前补充，请勿粘贴用户隐私）\n",
  });
  return "https://github.com/SIGMAREAL/PEtwinsMacOS/issues/new?" + query;
}
export const creationDrafts = Object.freeze({
  restart: draft(
    "首次桌面接入未完成，App 重启后就绪",
    "首次接入只观察到等待桌面确认，没有明确失败回执。App 退出并重新启动后，另一次接入已就绪。请核对首次等待期间的桌面回执与恢复路径。",
  ),
  arrival: draft("排查桌面接入异常", "创建后的桌面接入有失败或未收到结果的记录。请分别核对首次接入和后续是否恢复。"),
  native: draft("排查本地创建失败", "客户端记录过本地创建失败，请核对失败阶段以及后续是否恢复。"),
  images: draft("排查图片生成重试", "同一视角存在多次图片生成尝试，请核对重试原因及最终结果。"),
  creation: draft("排查宠物创建失败", "创建流程报告失败或部分失败，请核对失败阶段与重试结果。"),
});
