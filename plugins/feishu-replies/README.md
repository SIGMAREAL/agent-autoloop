# 用卡片回答飞书群问题

复用框架原生 `notice` FYI 回执，把答案作为卡片正文发回授权群。配套接收和 Codex 规则在 [飞书反馈场景](../../examples/recipes/feishu-feedback/ai/README.md)。用户在群里继续追问，现有规则续接 Codex 会话。

这是只发送的通道，不创建事件监听。将本目录的固定版本复制或链接到 `~/.agent-autoloop/plugins/feishu-replies/`。中台保持零运行时依赖；本插件独立安装官方 `@a2ui/web_core@0.15.0`（Apache-2.0），不采用社区飞书渲染器。复制完整目录后执行 `npm ci --ignore-scripts`，不增加 AI 权限或额外队列。

私有 `config.json` 的通道选项引用原 AI 配置，沿用其中 `cardNotifications` 的程序、profile 和 relayConfig：

```json
{
  "channels": {
    "feishu-replies": { "use": "feishu-replies", "key": "CHANNEL_KEY", "config": "/private/existing-ai.json" }
  }
}
```

AI 配置需有 `rule`，并启用原有 `cardNotifications`；传输配置 `chatIds` 必须只有当前一个授权群。多个群时拒绝发送，不能猜测目的地。Windows 的 Node CLI 等多参数入口可在 `cardNotifications.command` 配置程序数组，优先于 `program`。

在 `rules.json` 登记此通道，反馈规则设置 `channels: ["feishu-replies"]`、`tell: "needed"`，并加载最新 `feedback-instructions.md`。保留原有 `defaultChannels` 和其他规则；`tell: "never"` 会抑制回答回执。运行 `agent-autoloop check`，空闲时 `service install` 加载新通道。

Codex 最后输出：

````text
已准备当前问题的回答。

```agent-autoloop
{"notice":[{"title":"回复","text":"这里是答案。","key":"该问题的deliveryId","fyi":true}]}
```
````

只接受已配置规则的通知卡片（`notice`）：已完成的问答回执与仍打开的失败告警都会发送；告警关闭时将处理结果更新到同一条群消息，保留原通知便于追溯；需要选择或回答的 `ask` 卡片仍不由此通道处理。普通回答被封装为官方 A2UI Text surface，适配器自动将其中的 Markdown 表格转换为飞书原生表格，其他文字继续以 plain_text 展示；AI 不用输出飞书 JSON。收件群由配置决定，消息正文和 AI 无法指定其他地址。内容经 stdin 交给官方 CLI，以 bot 身份发送，用中台卡片编号作为幂等键；送达、重试及预算使用中台原有机制，不承诺跨外部服务故障的绝对一次送达。

表格保留前后正文顺序、表头、单元格和对齐方式，每页最多 10 行，所有行均保留供翻页。单元格使用普通文本，不执行提及或 HTML；代码块与普通含竖线文字保持原样。飞书表格只能位于卡片根级，因此分栏或按钮里的 Text 仍为普通文字。一张卡片最多转换 5 张表，每张最多 50 列，超出的表格按「列名：内容」逐行展示，不丢弃数据。协议依据：[飞书表格组件](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/content-components/table)。

建单回执 outbox 继续负责成功建单的卡片，并调用同一套 A2UI 展示；普通问答使用这里的原生 FYI，避免把每个问题都变成 Issue。MCP 默认仍为原有六工具，可分别配置只读 PR 查询、群内文档读取及本地多任务清单；代码、PR 写入、合并和发布权限不变。多任务的每个成功项沿用同一工单回执。

查看 `agent-autoloop runs 飞书反馈建单`、`why <轮次>`。暂停规则会停止处理新消息；移除此通道配置并重启即可卸载。测试 `node --test tests/feishu-replies.test.ts` 使用临时中台和假 CLI，不操作在线消息或数据库。

### 多规则专群只接收已完成的视图

在单群 AI 配置的 `cardNotifications.viewRules` 明确列出可以共用通道的规则名。配置 `allowedConversations` 必须只有该群 ID 的 SHA-256，不能启用 progress 或私聊。两条或多条规则可以发送保存在同一私有 stateDir 下的 A2UI 视图引用。通道对过程告警和普通文本只记录过滤结果，不向飞书转发。未配置此项时保留原有单规则行为。

## 官方 A2UI 与飞书映射

使用 [A2UI 1.0](https://a2ui.org/concepts/sdks/) 的官方 Basic Catalog；`ui.mjs` 通过官方 MessageProcessor 校验协议和组件，再通过 NodeResolver 解析数据绑定，最后自行生成飞书 JSON 2.0。协议与绑定没有自行重写。

基础组件支持列、行、文本、分隔线、按钮、头像和折叠详情。导航只允许指定的 GitHub 页面、飞书表格、运营看板和素材分享链接。只有确认表单可以使用受信任配置列出的输入项、选项和提交动作，禁止转发。结果通知通过飞书 API 用新的完整快照更新同一消息。

## 三个场景共用一套展示

`github-view.mjs` 是唯一的 GitHub 单条展示定义：`githubItem` 归一化资料，`githubView` 组合 A2UI 组件。`pullRequestNotice` 展示一个 PR，`pr-view.mjs` 只负责查询摘要、分页和组合多个相同 PR；`issueCreatedView` 复用同一套标题、作者头像与资料链接、状态、创建/更新时间和入口按钮。三处均调用 `ui.mjs` 中的官方 Core 与飞书适配器，不另写飞书卡片模板。

`issueResultView` 复用同一单条定义，增加简短结果和实际 PR／评论入口，处理时间使用通知配置的显式时区。通知选择、收据和原卡更新由独立的 `ithaca-results` 插件负责。

修改 `github-view.mjs` 的条目结构或 `ui.mjs` 的样式映射，三个场景一起生效。资料不夹带飞书组件；时间明确为上海时间，缺失值显示未知。查询每页 8 条，最多 10 页；超限列明展示数量和完整仓库入口，查询失败仓库单独标注。

这个目录也是私有本地包 `@agent-autoloop/feishu-a2ui`。消费者通过锁定的 `file:` 依赖安装，运行 `npm ci --ignore-scripts --install-links` 将包及官方 Core 安装到自己的 `node_modules`；复制消费者部署时携带此目录，无需运行时寻找旁边的插件。引擎仍然没有运行时依赖。

统一的是展示层。Issue 回执仍由原 outbox 冻结与发送，新 PR 与查询仍走各自原生 FYI 及既有发送键。已经冻结的旧 outbox 内容原样保留，不为换样式重发历史消息。

只读 `list_pull_requests` 在本次查询后生成 A2UI 数据文件，并返回 `uiCards`。Codex 将每项 title/text 原样用于 notice，key 使用问题 deliveryId 加分页序号。`text` 是 `a2ui:<SHA256>`，文件在私有 AI `stateDir/a2ui` 下，以 0600 保存；加载检查私有权限、文件类型、大小及内容哈希，不接受路径。卡片内容较长也无需扩大中台 text 限制。文件保留用于原生回执重试和审计，备份/清理时须保留仍可能重试的引用。

```sh
npm ci --ignore-scripts
npm test
```

仓库开发可运行 `npm run feedback:install` 后再跑快速测试；此命令同时安装两个插件与两个反馈包的固定依赖。共享源码变化后重新运行，以更新消费者内的副本。插件行为测试覆盖官方绑定校验、单 PR 与列表条目一致、Issue 链接/作者/时间、空态、分页、查询失败、非法动作、引用校验和真实通道的假 CLI 交付；不发送在线测试消息。

## GitHub 作者头像

三个场景校验 GitHub API 的 avatar_url 并保留用户 /u/、应用机器人 /in/ 路径，重建固定 CDN 地址，视图用官方 A2UI `Image`（`variant: avatar`）表示。发送适配器仅下载该固定来源的 80px PNG/JPEG，禁止重定向并限制大小/超时；以现有 bot 身份调用 `im images create`、`image_type: message` 上传，再用飞书 img 显示 40px 圆形头像。头像旁保留作者资料链接，不映射或猜测飞书成员身份。

复用原应用的 `im:resource` / `im:resource:upload` 权限和 CLI profile，不增加 AI 工具、群发送权限或事件监听。`stateDir/avatar-images` 下私有缓存按应用和 profile 隔离，一天后刷新；同张卡片重复作者只下载/上传一次。缓存只保留图片 key 和时间，图片字节通过 CLI 标准输入上传，不写入本地文件。下载/上传失败时仍发送名字和链接，不阻塞 PR 答案；下次卡片重新尝试。

### 可选的实时进度

企业模式每个通道只绑定一个群或一个 directUser。AI 配置的 progress.hubDb 指向同机中台只读投影，progress.afterRow 是启用前消息的最后一个 rowid。用反馈标识、规则和本轮的事件绑定卡片，显示排队、当前步骤、重试及结束。回复通知 key 使用原 deliveryId，更新原进度卡。没有匹配标识时走普通新卡。卡片仅展示已知工具的固定步骤名，不公开调用参数、返回值或模型思考。原群模式不启用时不依赖进度数据库。

## 猫在助手的五套 A2UI 模板

| 模板 | 场景 | 保留的 surfaceId |
| --- | --- | --- |
| Message | 回答、授权提示、排队、进度、失败、完成 | reply |
| Entity | Issue、单条或多条 PR、Bug 详情、开发结果 | github、旧版 pr_list |
| Report | 运营统计、邀请码、激活、引导路径、Bug 清单 | operations |
| Resource | 素材入库、分享、下载、在线表格 | assets、sheet |
| Form | Bug 确认、补充、撤销、过期 | feedback |

在 [design.mjs](design.mjs) 维护模板、状态、间距、按钮和报表模块。飞书使用 [ui.mjs](ui.mjs) 将官方 A2UI Core 解析结果转成原生卡片。[助手前端](../../examples/recipes/web/README.md) 通过 [A2UI 解析器](../../examples/recipes/web/packages/a2ui/index.mjs) 绑定页面模块，共用 Kumo 和 [design.css](../../examples/recipes/web/packages/ui/design.css)。报表按需加载，素材分享保留无脚本下载列表。表单动作仍需受信任的表单配置，模板不授予任何数据权限。

修改模板后运行仓库根目录的 `npm run feedback:install` 更新各插件的本地依赖副本，再运行 `npm run test:feedback`。在仓库根目录执行 `npm run web:install && npm run web:build && npm run web:test`。发布时保持通道、任务程序和网页使用同一版本，旧卡片和固定链接不需要重新生成。

### 可组合组件

- 素材库查询和保存回执共用 Gallery。默认按分享顺序预览前九个图片或视频，单图放大，多图并排或宫格。九项以内逐项下载，更多文件从完整目录获取。只需文件名或不适合展示图片时，工具选择 layout=list。
- 飞书端只从当前只读分享取素材，用配置的 FFmpeg 生成最长边 896 像素的 PNG。视频取首帧并读取时长。预览上传到飞书后独立于原分享的有效期，含预览的卡片关闭转发。单个预览失败不影响其他文件和下载链接。
- 运营查询的 blocks 顺序同步到卡片和 Kumo 看板。MetricStrip 直接读取统计值。Trend 用完整的 2 至 31 天数据。Ranking 只在学校与邀请码一一对应时用邀请码结果画图，其他情况保留明细及看板。图表可能导致超出卡片大小限制时，优先保留原表和链接。
- Steps 随中台的排队、执行、结束或取消状态更新，不推算剩余时间。普通答复和已保存的旧卡片继续使用基础目录。
