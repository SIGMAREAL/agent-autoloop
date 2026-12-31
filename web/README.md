# 猫在助手前端

仓库根目录的 `web/` 是独立的前端 Monorepo。中台和命令行可以在未安装前端依赖时运行。仓库根目录用 Node 24 或更新版执行以下命令。

```sh
npm run web:install
npm run web:build
npm run web:test
```

前端只有一份锁文件。A2UI 使用 Zod 3，Kumo 可选的 Zod 4 工具未启用，依赖解析设置仅在本工作区生效。新增独立网页应用放在 `apps/` 下。

| 目录 | 职责 |
| --- | --- |
| `apps/assistant` | 唯一 React 入口、HTML 外壳、飞书登录、视图刷新和分享清单 |
| `packages/api-client` | 识别原链接、同源会话请求、校验分享文件编号和下载 |
| `packages/a2ui` | 复用飞书插件的模板定义和卡片解析，用 A2UI Core 解析页面模块 |
| `packages/templates` | 共用的文档渲染、报表与引导路径、素材浏览和反馈表单 |
| `packages/ui` | Kumo 页框、主题、品牌、分享按钮和页面状态 |

## 五种模板

网页与飞书从 `plugins/feishu-replies/design.mjs` 选择模板。网页共用 `frame.jsx` 的 Kumo 页头、主题、分享和状态组件。两套 Worker 各自保留原来的验证方式。

| 模板     | 链接打开后                                                                               |
| -------- | ---------------------------------------------------------------------------------------- |
| Message  | 展示发送时的答复，支持标题、加粗和表格                                                   |
| Entity   | 展示 Issue、PR 和处理结果的发送时快照，原链接可查看 GitHub 最新状态                      |
| Report   | 运营和新手引导使用实时查询，只有文字的报表保留原文                                       |
| Resource | 素材使用原有 24 小时授权。下载地址与飞书表格保持原目标                                   |
| Form     | 读取现有反馈草稿。仅原提交人能在 24 小时内确认或取消，与飞书共用一次性结果，保持演练模式 |

## 发布与权限

一次构建生成两个可独立部署的静态目录。两个域名的入口文件沿用原名，内容相同。报表按需加载。不要把配置、凭据或私有文件复制进任一静态目录。

- [会话和报表](../examples/recipes/maozai-ops/README.md) 的 `/v/<id>` 仍向本站 `/api` 请求，服务端每次核验原会话权限。
- [素材库](../examples/recipes/maozai-assets/README.md) 的 `/s/<token>` 从服务端已授权的清单渲染。有效期、预览和原文件下载仍由素材 Worker 校验，禁用脚本也可以下载。
- 同一提交构建成功后，在两个 Worker 目录各执行一次 `wrangler deploy --keep-vars`。单独执行任一 Worker 的 `npm run deploy` 会先调用同一构建，再发布该 Worker。
