# Agent Autoloop + Codex 反馈分诊

[云端调度和多台 Mac 执行 Codex](POOL.md)涵盖跨网接单、复用现有权限、Dot 回源、故障处理与回退。

## 可选的运营问答

只开放汇总时，在私有配置中设置 `"operationsStats": { "sshHost": "operator-production-alias", "readonlyRole": "operator_readonly_login" }`，不启用 `newUserDrag` 和 `rawProductionData`。将 [统计查询说明](operations-instructions.md) 加入对应规则。群聊从明细切到汇总时使用新的 Agent 名称，避免续接含旧明细的对话。

`get_operations_stats` 在生产只读事务内聚合，返回时段去重总数、逐日人数和官网、商店、其他、未上报四类渠道统计。查询可指定日期或最近天数、是否查询活动以及展示形式。「开始创建」统计有创建记录的去重用户。「创建成功」只看同一设备在创建后、统计截止前是否有 desktop_pet.drag_released，按用户去重。其余开始创建的人列为「暂未确认」，不判定为失败。注册人数按时段内注册、当前有效、未合并、未删除的非测试账号计算。逐日注册转化以注册日分组，创建成功以创建日分组，观察至查询时段结束。不同日期、不同渠道可能有重复用户。

展示由 AI 按本轮要求选择。默认 `answer` 原样保留简答或自定义表格，`daily` 给简答补标准逐日表，`report` 展示获授权的业务报表，`dashboard` 才会生成带实时入口的可视化卡片。提供 `view` 参数可以筛选数据，单独传它不会生成网页。部署时同步更新启用统计的规则和独立 MCP 服务。

如已授权某个群的所有成员查看运营明细，在该群独立的私有配置中另设 `operationsDetailChatId` 为该群的 open_chat_id。收件箱、唯一允许的会话和唯一回执群必须匹配。使用独立的 `stateDir`，将汇总规则中禁止展示个人明细的内容替换为下面这段。

> 本群全体成员已获授权查看完整运营明细。直接实时查数，不要求成员手工提供报表或改用私聊。需要完整明细时，get_operations_stats 选择 presentation=report，返回的 uiCards 包含逐日汇总、真实用户 ID、注册资料、手机号、邮箱、宠物创建、设备和行为明细，未采集的字段会注明。把每页的 title、text 原样放入本群 notice，fyi 为 true，第一页 key 是原 deliveryId，其余页加 -ops-1、-ops-2 依次递增。不要改写引用，不转发到其他会话、素材库或公开工单。若对方问为什么、表示没看懂或需要比较分析，按对方指定的形式直接回答。查询失败说明实际原因，不能让成员自己统计。

部署邀请码统计时，维护者先在业务库执行一次 `psql -X -v ON_ERROR_STOP=1 -v reader=已有只读角色 -f invitation-registration.sql`。此视图只提供兑换记录 ID 和注册判定，助手无需直接读取认证审计或登录回调。不要将部署凭据交给助手。部署后使用该只读角色验证视图可查且未获得审计表权限。

明细群还可在私有配置 `operationsStats.invitationLabels` 内存放邀请码到渠道名的映射（例如 `{"DEMO1234":"示例学校"}`）。邀请码按实际使用记录计算，多次可用的码可能始终为 active。有效账号按合并后的账号去重。手机号和邮箱用码核对注册审计及首次登录顺序。微信和 Apple 用码核对同一账号和设备在对应回调内的注册标记。登录用码、创建宠物时补填、临时访客和测试账号不计入注册。审计缺失或无法判定的账号单列待核验。仅在原群卡片展示绑定资料。明细超过 500 条时返回合计并提示缩小范围。将下面内容附加到该群规则。

> 查询邀请码、学校渠道、用码人数或绑定的注册账号时，调用 get_operations_stats，传 invitationCodes 数组（邀请码或学校名）。追问这批高校邀请码、全部已配置渠道、没有重新列码时传 invitationCodes="configured"。未指定时段默认累计，可用 days 或 from、to 按用码时间筛选。只用邀请码查询结果回答，禁止用整体注册数替代。分清用过码的注册账号和注册时填码的人数。访客用码次数看 guest_uses，只在创建宠物时用码的账号数看 creation_only。有待核验时明确列出。邀请码明细卡片按上述 uiCards 规则原样回复。没有查到码、没有使用记录和查询失败要区分。

工具只把汇总和卡片引用返回模型。明细在该群私有目录内保存为 A2UI 表格，超出单卡时分页，每轮最多十张。此选项不开放任意 SQL。

成员私聊使用按发送者分开的会话。仅在 `members.fullAccessSubjects` 列出经核实的私聊 subject（应用内 open_id 的 SHA-256 十六进制摘要）。当前事件的来源、subject、原会话身份和应用必须一致，才为获授权的私聊启用同一只读连接的明细和原始查询。删除授权时同时切换 Agent 名称，避免续接旧会话。不要在共享成员配置的顶层启用明细权限。

私有配置设置 `"newUserDrag": { "sshHost": "operator-production-alias", "readonlyRole": "operator_readonly_login" }` 后，现有 Codex 增加
只读 `get_new_user_drag_report`，沿原群回复卡片回答“今天新增多少人、是否都成功”“谁没有拖拽”及名字追问。
默认统计北京时间今天有宠物创建记录的用户，包括此前注册者；排除后台标记测试用户及 pet-sync 恢复，按用户去重。
支持任意 `from` / `to`：日期包含首尾两天，ISO时间可精确到小时，结束不含；缺省仍是北京时间今天。
`channel` 可筛官网、应用商店或实际其他渠道；表中直接展示渠道及原始上报证据，不从版本号猜渠道。
不按注册日期筛选，不混入尚未创建的账号。成功只看对应设备创建后的拖拽，
`pet_id` 缺失不阻塞。返回全部用户/宠物明细、Native 上报系统版本、App 版本、渠道、次数与最后时间。
缺字段标未上报，不增加云端完成、截图等门槛，不从无拖拽推断故障，不重试创建或生成。

查询每次从现行生产配置发现 API、数据库与连接，核对生产角色及实际数据库网络，固定 SQL 在
只读可重复读事务执行；不接受消息里的主机、路径或凭据。SSH 使用接单机器已有身份及 known_hosts。
另设 `"rawProductionData": true` 才启用 `query_production_data`，让 AI 用 SELECT/WITH 直接查原始业务表及
information_schema，支持时段、任意联表与统计。结果默认100行、最多1000行，超过时明确 complete=false。
SQL限定单条 SELECT/WITH，支持普通引号和行注释；反斜杠、美元语法、块注释不在只读子集内。
数据库必须预先配置独立 LOGIN（非管理员、无角色成员资格、无业务写权限），通过容器内 Unix socket 登录；
只授 CONNECT、public USAGE、现有业务表 SELECT，默认事务只读。工具会在同一事务检查实际身份和权限，
不用管理员连接 SET ROLE；无密码生成或凭据返回。原始数据默认仅作回答依据；联系方式及业务标识的展示范围服从可信部署规则。仅在规则明确授权的原群、用户明确请求的业务查询中返回相关实际值，缺失不猜。公开 Issue 继续脱敏，凭据始终不输出。
生产无需部署此脚本，App 无需更新。不开启配置时，原 MCP 工具集不变。

单条统计问答复用现有 A2UI 表格适配器。模型只写文字时，按同一次查询结果补上每日数据和时段去重合计。已有表格、其他视图和多次查询的比较结果保持原样。超过单条回执长度时只附去重合计，并标注范围。

此目录是独立的 AI 侧包。飞书传输端只向本机接口投递消息；AI 侧负责保存资料、
调用 Autoloop 和提供 GitHub 工具。传输端不导入此包，也不持有 GitHub 凭据。

允许回答群内问题、判断反馈、查询重复项和创建指定仓库的 Issue。答案放在原生 FYI
卡片中发回原群；成功建单继续发送固定工单回执。不安装自动修代码、提交、PR、合并、
发布规则。消息不按关键词或固定话题过滤，是否回答或建单交给 AI，见 `feedback-instructions.md`。

## 运行前提

- Node >=24；官方 Agent Autoloop v1.9.3，源码提交
  `dd4187a495bbd81ff5bc1c1e70de08ee11ed1fc9`。
- 已由用户登录的官方 Codex CLI；本次使用独立安装的 0.170.0，复用原登录，
  不读取或复制登录凭据，不修改原全局 CLI。
- 已登录且可查询/创建目标仓库 Issue 的 `gh`。
- 仓库根目录运行 `npm run feedback:install`，安装锁定的官方 MCP SDK 与共享 A2UI 本地包；本包测试用 `npm test`。完整部署须带上 platforms、packages 和 services 的依赖，按固定版本整体切换。共享展示源码变化后重新安装，更新消费者内的副本。

私有配置放 Git 外，权限 0600，示例：

```json
{
  "stateDir": "/private/feedback-ai-state",
  "contextRoot": "/private/autoloop-home/worker",
  "allowedConversations": ["SHA256_OF_AUTHORIZED_CHAT_ID"],
  "repo": "owner/repository",
  "port": 3351,
  "hubUrl": "http://127.0.0.1:3350",
  "sourceToken": "AUTOLOOP_SOURCE_KEY",
  "token": "PRIVATE_INGRESS_TOKEN",
  "rule": "飞书反馈建单",
  "codexProgram": "/private/codex-install/node_modules/.bin/codex",
  "model": "MODEL_FROM_USER_CONFIGURATION",
  "effort": "high"
}
```

`sourceToken` 仅是本来源密钥，不是 Autoloop 的 owner 密钥。不要把 Autoloop 自带
的管理 MCP 配入反馈 Codex，否则 Agent 可能自行回答审批卡片。现有传输配置的
`target` 指向 `http://127.0.0.1:3351/feishu`，token 与这里一致。

```sh
node main.mjs --config /private/ai.json
```

接口固定监听 127.0.0.1，Bearer 鉴权；`Idempotency-Key` 必须等于 deliveryId。
成功回执只代表资料已持久接收，不代表 Issue 已创建。完整消息与附件字节在同一个
SQLite 事务中落盘后才应答；本地资源文件是可恢复缓存。向 Autoloop 投递时复用
同一 event.id。已接收但未路由的事件记录为 `routing_held`，不堵塞后续反馈。

图片和录屏每条消息的原件总量上限为 50 MiB，保持在既有 72 MiB JSON 接口预算内。
MP4/MOV/WebM 保留原字节和视频类型。可选媒体配置使用固定的本机程序：

```json
{
  "media": {
    "ghProgram": "/private/gh-2.106.0/bin/gh",
    "ffmpegProgram": "/private/ffmpeg"
  }
}
```

`read_video_frames` 仅按持久附件编号读取，每次最多六个明确时间点，返回带时间戳的
JPEG 采样；不运行附件中的程序，不访问视频内的网络资源，不把采样说成连续观看或听过音频。
`create_issue.attachments` 由 AI 选择同群真实消息的图片/录屏，使用官方
[`gh issue create --attach`](https://docs.github.com/en/github-cli/github-cli/attaching-files-with-github-cli)
上传为 GitHub 原生附件。该程序须支持 `--attach` 并复用已登录的用户身份；旧 CLI 在
写入领取前被拒绝，不会误记为未知建单。不会改动系统级 `gh` 或复制登录凭据。

模型只能指定 `deliveryId + index`，不能指定文件路径、其他会话、仓库或上传网址。
上传前核对持久字节摘要，临时文件使用程序生成的名称。CLI 部分上传失败但已创建工单时，
保存真实编号并报告 `incomplete`，不重建 Issue。PDF/ZIP 等非媒体仍作为 AI 资料，不宣称已上传。
附件须适合目标仓库的读者；不要将含无关个人信息的完整录屏机械附上。

被旧上限拒绝的历史资源可由操作员从同一消息重新读取，经 `Inbox.recoverAttachment`
补充到独立恢复记录，保留原投递摘要、原状态和判断。仅在确认原 `needs_info` 尚未建单时，
操作员可用 `reconsiderRecoveredMedia` 记录旧判断并重新交办；两方法均不暴露给模型。

## Autoloop 配置

在既有安装中使用独立反馈工作目录；`rules.json` 保留用户其他规则，新增反馈规则。
`sources` 必须登记该来源，配置里的来源密钥与它匹配。开启回答时，先按
[卡片回复通道说明](../../../platforms/feishu/README.md)安装只发送通道。

```json
{
  "agents": {
    "feedback": {
      "name": "Codex 反馈分诊",
      "worker": "YOUR_WORKER",
      "use": "codex",
      "program": "/private/feedback-codex-wrapper",
      "access": "read",
      "maxActive": 1,
      "timeout": 15
    }
  },
  "rules": [
    {
      "name": "飞书反馈建单",
      "when": { "source": "local", "types": ["feishu.feedback"] },
      "to": "feedback",
      "cwd": "/private/feedback-workspace",
      "prompt": "FULL_CONTENTS_OF_feedback-instructions.md",
      "resume": true,
      "maxActive": 1,
      "tell": "needed",
      "channels": ["feishu-replies"]
    }
  ],
  "channels": { "feishu-replies": { "name": "群问题回答" } }
}
```

专用 wrapper 设置 `PETWINS_FEEDBACK_AI_CONFIG`，再执行
`node /installed/path/ai/codex-wrapper.mjs "$@"`。它强制只读、忽略用户配置和执行
规则，仅配置反馈 MCP，禁用 shell、浏览器、其他应用/插件、记忆和子代理。
登录仍由 Codex 官方 CLI 自己读取。0.170.0 不允许 `--trust` 与
`--ignore-user-config` 同用；不要为消除该错误取消隔离。

在 Codex 0.170.0 中，`approval_policy=never` 不会自动允许 MCP 写入。wrapper 根据
用户对建单的明确授权，只给 create_issue、record_decision 配置逐工具
`approval_mode="approve"`，并固定 enabled_tools 白名单；不放开全部 MCP 工具，
不把写入伪装为只读。只读文件沙箱和 shell 禁用同时生效。
Codex 成功退出后还要核实本轮每条反馈已记录决策；缺失时向 Autoloop 报告失败，
保留原会话供重试，不以模型口头“处理完成”代替实际结果。

反馈 MCP 默认有：read_context、read_feedback、find_issues、read_issue、create_issue、
record_decision。没有任意路径、仓库或 API 参数。GitHub 写入仅允许创建 Issue，
必须先查询重复项；已记录决策的消息不能再次建单。不设测试词、机器人话题或
产品类别的硬门禁；具体内容是否值得记录由 AI 结合上下文判断。
已知敏感标识、联系方式和凭据格式不得进入 Issue 草稿。

### 可选的跨仓库 PR 查询

在私有 AI 配置设置 `prRepositoriesFile`，指向 0600 的 JSON 仓库数组文件，例如
`["example/app", "example/backend"]`。配置后额外启用只读 `list_pull_requests`；默认仍是六工具，其他可选能力分别开启。
沿用已授权 PR 通知的仓库范围即可，不把真实清单提交到仓库。

该工具只 GET 白名单仓库的 open PR（含草稿），返回编号、标题、作者、链接及覆盖情况，
不读代码或 PR 正文，不暴露任意 URL/API。查询有分页、并发与时间上限；某仓库失败或到达
上限会明确标记 `complete:false`，不能把部分结果说成全量。原有两个写工具的授权保持不变。
更新 wrapper/MCP 固定代码路径后，下一轮会加载工具；无需另开飞书监听。

### 可选的会议纪要、多维表格与多任务

```json
{
  "documents": {
    "enabled": true,
    "program": "/private/bin/lark-cli",
    "profile": "EXISTING_APP_PROFILE",
    "identity": "bot"
  },
  "multiIssue": true
}
```

`documents` 开启只读 `read_shared_document`，只接受授权群中该条原消息分享的飞书
`/docx/`、`/wiki/`、`/minutes/` 或 `/base/` 链接。复用官方 CLI 的 `docs +fetch`、
`minutes +detail` 和只读 Base API；Wiki 保留原 Docx 路径，仅在返回不支持的 bitable 类型时
用 `drive +inspect` 解析实际 Base，旧 Wiki Docx 不增加权限要求。
身份必须明确配置，不会因无权限自动换成个人身份。
应用只读 scope 与资源分享权限都须满足；权限错误原样报告所缺 scope 的名称，
不开启全文搜索、编辑、权限申请或音视频下载能力。
官方 CLI 1.0.100 的这组调用使用 `docx:document:readonly`、`minutes:minutes.basic:read`、
`minutes:minutes.artifacts:read`；逐字稿由同一产物入口取得。Base 使用
`bitable:app:readonly` 读取元数据、表、字段和记录；Wiki 节点解析使用 `wiki:node:read`，
图片使用下载素材的只读权限。资源本身还必须分享给配置的身份。妙记尚在生成时明确报告未就绪。

正文保存在 `stateDir/document-snapshots` 的私有快照，绑定原消息与链接；分页和重试读取同一版本，
返回 revision、snapshotId、coverage、partial 与 nextOffset。AI 必须读完分页再判断覆盖范围。
文档读取可见 Markdown 和评论；妙记读取摘要、待办、章节与可用逐字稿。缺逐字稿时明确为部分资料，
不把摘要当整场会议。Docx 不自动读取嵌入图片、子文档或关联的其他资源。
快照与原反馈同属私有资料，备份及保留时一起管理，不写进公开 Issue。

Base 保留链接中指定的 `table`/`view`，按 API 分页读取最多 50 张表、每表 500 个字段、
合计 2000 条记录；达到上限时明确 `partial:true`。返回字段类型、记录值及图片索引。
`read_shared_document_image` 只接受当前原消息已读取快照中的 `imageIndex`，返回真正的 MCP 图片内容，
支持 PNG/JPEG/GIF/WebP，单图最多 10 MiB；不接受模型提供的文件路径、素材 token 或下载网址。
图片按记录与字段绑定，下载时携带 Base 权限上下文；只保存在私有目录，并核对实际文件类型。
后续分页及图片重读复用本条消息的快照和已下载图片。新的群消息重新读取当前数据。

`multiIssue` 开启本地写工具 `plan_actions`。AI 在任何分项写入前冻结 1–50 项任务清单，
每项用稳定 actionKey 独立查重、记录判断和创建 Issue；中断后读取 actionPlan 续办。
每项有决策后父消息才算完成。GitHub 标记同时绑定原消息和 actionKey，
未知写入只查原标记，不重复 POST。成功项分别沿用同一官方 A2UI 工单回执。
已有消息、单 Issue 标记和原 outbox 不重建；新增表只保存启用后的多任务事实。
此选项仅为本地任务清单授权写入，未扩大代码、仓库或群消息发送权限。

### GitHub 写入失败与恢复

创建前在原私有数据库记录已检查的草稿和请求事实，失败时保留经过脱敏的 HTTP 状态、请求编号、
CLI 错误与退出信息。明确的 HTTP 拒绝释放本次创建占用；超时、断连、无效响应等未知结果继续保留原标记，
后续只核对同一请求。图片附件创建沿用原媒体结果处理，已确认的 Issue 与发送回执不重做。

一批反馈中只有部分创建失败时，完成校验接受已持久记录的实际阻塞，生成“反馈部分完成”卡片，
逐项列出已创建、已有工单、待补信息及未完成原因；保留本轮其他问题的回答。
未处理任务没有决策且没有实际错误记录时仍判失败；部分完成不会写成全部业务已完成。

操作员恢复入口不在 MCP 工具集中。先确认原轮次已经停稳，再执行：

```sh
node services/feedback/ai/recover-issue.mjs \
  --config /private/feedback-ai.json --delivery-id DELIVERY_ID \
  --action-key ORIGINAL_ACTION_KEY --reason "操作员核对原创建请求"
```

若找到原标记，只恢复原编号。若未找到，默认不重新创建。操作员明确允许重试时增加
`--retry-absent`，程序成功完整核对到原消息时间、写入恢复审计后，使用原标记和原草稿续办。
旧版本未保存草稿的失败项还需 `--draft-file /private/original-draft.json`，内容为原请求的 `title`、`body`、`attachments`。
附件保留原消息引用，恢复时重新核对同群资源并上传；旧草稿没有附件字段时须补齐原引用，或显式加
`--without-attachments` 确认原请求没有附件，避免静默丢失媒体。
核对失败、覆盖不完整、仍在创建或不是未确认项时不能解锁；已完成的分项与工单卡片保持原样。

## 建单后的原群卡片

用户授权后，在私有配置添加：

```json
{
  "cardNotifications": {
    "enabled": true,
    "program": "/private/bin/lark-cli",
    "profile": "EXISTING_APP_PROFILE",
    "relayConfig": "/private/existing-relay.json"
  }
}
```

应用须有 `im:message:send_as_bot`。发送复用官方 CLI 的现有应用 profile，身份
固定为 bot，目标由来源会话散列映射回现有白名单群。无需卡片交互回调、管理权限
或新的机器人。AI 没有任意发消息工具；确认新建的 Issue 通过共享 A2UI 生成工单卡片，包含
标题、作者头像及资料链接、状态、创建/更新时间和指定仓库入口。它与新 PR、PR 查询共用展示组件及飞书适配器。普通问题、重复项说明或需要澄清的内容，由 AI 判断后用
原生 notice FYI 输出答案卡片，走独立 `feishu-replies` 通道；不机械逐条回复。

纯问答仍用 `ignored` 记录“无需建单”的分类，回答正文存中台卡片与回执日志。
已记录分类不重复创建 Issue；本轮当前问题需要回答时仍完成回复，避免重派丢答案。
原生回答卡片与下面的建单 outbox 分别由各自现成的持久机制交付，不增加第三套队列。

建单决策和回执 outbox 在同一个事务落盘。发送前冻结卡片内容并记录 sending，
使用稳定幂等键。成功保存消息编号；未知结果或发送中崩溃保留 uncertain，不自动
重发。明确的权限/参数拒绝记录 rejected，修复后操作员可显式重试：

```sh
node main.mjs --config /private/ai.json --retry-rejected-cards
```

此命令不会重试 uncertain/sent 项。outbox 上线前已经建好的 Issue，需要操作员
核实后调用 `Inbox.queueCard(feedbackId)` 一次补队；不会靠重复创建 Issue 发回执。
回执错误不阻塞新消息派发；Autoloop 暂时不可达也不阻塞已有 Issue 的回执。

## 运维与恢复

- `agent-autoloop status` / `runs 飞书反馈建单`：查看运行结果和等待状态。
- `GET /health` 使用同一 Bearer token，仅输出接收队列与卡片状态计数。
- `routing_held`：先用 Autoloop 核对事件及规则。暂停期间的事件由操作员决定是否
  `replay`；无匹配规则的事件先修正规则并按来源记录人工处理，不能靠重复同一 ID
  假装已路由。实际已有目标规则的 run 后，运行下面命令核实并解除本地 held：

```sh
node main.mjs --config /private/ai.json --reconcile-routing
```

- GitHub 创建前持久记录 creating。连接断开等未知结果变成 uncertain；再次调用
  只查询最近 Issue 的稳定标记，查不到就继续保留不确定状态，绝不盲目重复创建。
- 本机资源缓存缺失/损坏时，从 SQLite BLOB 校验并恢复。备份必须保留数据库及
  WAL；运行中备份应通过 SQLite backup，而非单独复制正在写入的主文件。
- 安装使用 Autoloop 自带 `service install`，另用本账号 launchd 服务启动此接收端
  和原飞书传输端。三者状态分别检查；登录服务不等于电脑休眠时仍能接收。

真实飞书群图片/文件、真实新反馈建单、模拟写入错误和进程恢复分别记录验收，
不以本地合成测试代替真实链路证据。不为验证创建用户未授权的公开测试 Issue。

PR 查询结果包含真实创建/更新时间及 `uiCards`。后者引用同次查询生成的官方 A2UI 1.0 文件，存放在本配置 `stateDir/a2ui`；中台只传短引用，由只发送通道校验并渲染，不增加 MCP 工具或任意群发送能力。布局、样式与支持范围见[官方 A2UI 适配说明](../../../platforms/feishu/README.md#官方-a2ui-与飞书映射)。普通答案同样经过官方 A2UI Text surface，保持原有纯文本内容安全边界。

### 私有素材的历史附件与分享

为已授权的企业会话配置 `assets.keyFile` 和 `assets.history: true`，并复用 `cardNotifications.program`、`profile` 的飞书机器人身份。规则纳入 [素材处理说明](asset-instructions.md)。每次检索均返回全量分类和可分页的文件清单。分享必须由用户提出，卡片只用工具生成的 A2UI 引用。文件链接有效期 24 小时，可被转发，不能当作企业身份验证。

收到当前会话的真实请求后，历史工具才查询飞书。同一发送者的历史附件按当前请求绑定，默认 24 小时，最多 7 天，超过查询范围会标记不完整。上传仅接受本轮搜索得到的引用，最多 10 项，每项最大 100 MB，原文件名保留。同名异内容不覆盖。群提及范围和素材库设备绑定仍由原接收端控制。

历史附件单次下载最多 180 秒。超时或临时网络错误只重试出错的下载或上传步骤一次，权限不足、同名冲突和校验失败直接报告。启用实时进度后，自动重试期间保留进度卡。保存成功的回执使用独立的去重标识，重复投递只显示一次。专用群中同一个人重复确认同一设备只绑定一次，回执发送失败后可再次确认补发。

后台可用 `modelCatalog` 指向与当前 Codex 版本和模型一致的本机模型目录 JSON。切换模型时同步更新。开启 `fastFinish` 后，收到 Codex 完成事件和最终答复才会收尾，仍检查持久化决策。

### 把原会话的 Excel 附件转成飞书在线表格

在已启用历史附件的会话设置 `sheetImport: true`，把[素材处理说明](asset-instructions.md)中的导入规则加入助手提示，允许按发送者明确要求将本人附件导入原会话。通过 `docs:document.media:upload`、`docs:document:import` 导入，使用 `sheets:spreadsheet:read` 核实新表，使用 `docs:permission.member:create` 和 `docs:permission.member:retrieve` 为原群或私聊本人添加并核对编辑权限。使用应用身份，无个人账号授权或公开分享。

`import_chat_sheet` 只接收当前请求的 `deliveryId` 和 `search_chat_history` 返回的 `ref`，支持单个 20 MiB 以内的 xlsx、xls 和 csv。导入结果和任务票据保存在原会话的私有收件箱，重复请求复用同一张表。创建请求结果不明且没有票据时，先人工核对应用云空间，避免重复创建。若已确认原请求撤回，助手会取消待发的追问。

### 群内邀请码与进度

仅在已授权的明细群设置 `operationsStats.localSchoolLabels: true`。显式要求绑定时，用 `bind_invitation_labels` 传当前 deliveryId 和 schools 数组（每项 code、school），一次返回保存结果和实时卡片。只接受当前文字明确列出的对应关系，逐项核对真实码，不覆盖已有名称。名称只进入该群本地收件箱。生产数据仍只读。查询使用 `get_operations_stats`，以 totals.signups 为跨码去重后的已核实注册人数，按 countingMethod 解释。群内配置的预置名称优先，合计不累加各学校的人数。

启用进度通道的收件箱可设置 `progress.localPing: true`，单独的在线询问由进度卡直接响应。带其他问题或附件的请求仍交给 Codex。启用历史访问后可用 `read_history_image` 查看同一发送者此前在当前会话分享的图片，使用本次搜索返回的 ref，最多 10 MiB。

## Bug 专群收集、查询和最终提醒（按需启用）

本模式复用企业飞书的单一连接。企业接收端 `dedicatedGroups` 每项含唯一的 chatId 和独立回环地址及令牌 target。只收该群真人消息，不要求提及，不动普通群、提及群和私聊。使用独立私有收件箱、来源密钥和接单规则，规则提示词见 `bug-policy.md`。避免将群聊、个人标识、密钥或配置写入仓库。

在权限为 0600 的专群 AI 配置中增加 `bugGovernance`，字段包括开始接单时间戳 `since`（毫秒）、企业应用 `tenantApp`、企业 CLI 配置名 `profile`、固定私群 `target`、群主 `ownerOpenId`、默认 GitHub 负责人 `owner`、本地源码目录 `source`、基准分支 `base`、独立私有状态目录 `work`、历史清单路径 `historyFile`、专群事件源 `eventSource`、查询规则名 `queryRule`、跟踪规则名 `trackingRule` 和中台只读数据库路径 `hubDb`。指定 `mode: "tracking"` 和 `live: false`。仅绑定该群的 SHA-256，启用 `cardNotifications.enabled`，沿用企业 profile 和 program。relayConfig 只含企业 appId 和唯一授权群 chatIds。把查询、跟踪和可选的变更规则名放进 `cardNotifications.viewRules`，关闭 progress。该模式只让 feishu-replies 投递已完成的 A2UI 视图，收件箱不再发送建单卡片。通用 PR 轮询配置 privateBranches 排除专群分支。

1. 暂停旧定时任务。以 0600 权限保存历史 JSON，顶层为 repo 和 cases。每项含工单号 number、脱敏标题 title、影响权重 impact（1、3 或 8）和 events。每条记录含唯一摘要 key、毫秒时间 at 和核实后的 kind。report 和 repeat 表示独立上报和已核实复发，followup 为补充，unconfirmed 为待核实。没有历史时提供空数组。不要导入聊天原文和身份信息。
2. 用 `node bug-worker.mjs check 配置路径` 核对企业私群，preview 预览历史清单。首次切换用 baseline 记录已有状态，不补发通知、不改 GitHub。升级保留原始 since 和 queue.sqlite。
3. 在 Agent Autoloop 配置两个 command Agent，参数依次为 Node、bug-worker.mjs、query 或 tick、配置路径。两条规则均设置 maxActive 为 1、tell 为 needed，channels 只选引用当前配置的 feishu-replies 实例。收集规则保持 tell 为 never。查询规则仅匹配专群来源的 feishu.bug.query，收集仅匹配 feishu.feedback。先更新中台规则和通道配置，在空闲时重载服务，再重启专群收件箱。查询复用报表与原生分页，单工单和最终提醒共用 GitHub 结果视图。回执只引用私有 A2UI 文件，重试由中台负责。可问「现在有哪些一直在反馈的 BUG」「列出历史所有 Bug 的处理进度」「#123 谁在处理」。答案限跟踪清单，读取实时 GitHub 状态，分开显示关联记录和报障次数。无优先级标签时，按影响与近 14 天核实的独立反馈建议排期，权重逐次翻倍，最高 16 倍。
4. 同一 tick 命令处理实时变更和每日漏单对账。给专群配置 bugGovernance.changeRule，在中台用同名规则订阅专群来源的 `bug.changed`，与 trackingRule 共用组、Agent 和原卡片通道，组并发为 1。原 trackingRule 改为北京时间每天 04:47（`47 4 * * *`）。变更和对账跨规则核对同一张卡片的回执。收件箱事务内记录新建和重复反馈，监听 SQLite 文件变化，重启补送，草稿和查询不触发。GitHub 侧按[仓库事件](../../github-watch/README.md)配置，核验事件进入新规则后再关闭高频检查。

   tick 更新本地排期与改进建议，仅为专群新建工单补默认负责人和 bug 标签。tracking 模式不调用开发、推送分支或创建 PR。直接关联修复 PR 退出草稿并通过检查后按提交提醒一次。人工核实版本和渠道后运行 `node bug-worker.mjs release 配置路径 工单号 版本 渠道`，下一轮发送验收提醒。复测通过后以相同参数运行 accept。普通进度、合并、关单、验收完成均静默。

5. 回放使用 `node bug-replay.mjs 配置路径 评审清单 源码目录 基准分支 负责人 输出目录`。清单是包含 number 和 analysis 的 JSON 数组，analysis 使用脱敏评审结论。只读核对收件箱、原消息、GitHub 来源标记和本地提交，使用内存替身拦截工单、通知、开发，连续执行两遍检查幂等性。不要将回放结果写回线上队列。

### 专群自动建单、方案审核和草稿 PR

单仓配置保留原仓库和基线。跨仓模式用 issueRoutes 映射组件到仓库，默认 product 指向 repo。在 bugGovernance.repositories 中为每个完整仓库名登记 GitHub 数字 id、所有者数字 owner、默认分支 base 和分工 description。两份清单必须一一对应。AI 按证据选组件，首次查重锁定本条反馈的目标，后续按仓库和工单号处理。仅默认仓库沿用历史记录和 include。

设置 bugGovernance.notifySince 为启用进度通知的毫秒时间戳，保留原 delivery.since。专群接收建单、关联、补充信息、处理阶段和草稿链接，也会接收仍待审核的托管草稿。按仓库、工单、阶段或提交去重。普通 PR 通知配置的 privateBranches 为每个接入仓库保留 bug-feedback/ 前缀，可与原有前缀组成数组。

要从只跟踪切到自动交付，保留来源、权限、查询、实时变更和每日对账。先新增只订阅该来源 `bug.develop` 的独立命令规则，设置独立组、并发 1、超时 55 分钟、tell 为 never。工作目录为工作区根目录，命令为 `~/.local/bin/petwins-storage run PEtwinsMacOS -- /绝对路径/node /绝对路径/bug-worker.mjs develop 配置路径`，依赖 Node 26、本地源码对象、离线 npm 缓存、已授权的 Codex 和 GitHub 登录。桌面端测试用的 Node 目录使用原有 nodeBin。

收集规则使用 bug-policy.md，关闭 resume，AI 配置启用 multiIssue。移除 confirmation，将已授权的只读诊断设置移至 diagnostics。设置 bugGovernance 的 mode 为 review、live 为 true、delivery 为 `{"reviewer":"owner","since":启用时的毫秒时间戳,"include":[],"rule":"企业 Bug 自动修复"}`，rule 与新增规则同名。先在两台主机执行 check 再启用。需要停用时恢复 tracking 和 live 为 false。确认卡演练与自动交付互斥。

启用后受理的新 Bug 与明确关联的重复反馈按仓库和工单号合并。首次仅执行只读排查，保存工单版本、主分支提交、现象、复现状态及依据、判断、修法、风险、影响范围、预计工作量和验收方法。专群收到 A2UI 方案卡片，点“打开方案审核”使用原有飞书身份确认页。只有飞书群主、企业超管及指定审核人的身份一致才接受审核。普通群成员、模型、群消息、Webhook 和旧演练表单均不能批准。缺证据或紧急时不允许批准。可暂缓、要求补充、打回重查或标记无需修复。不会自动关闭 Issue。

双机部署时，bugGovernance.runner 指向两台机器各自的私有文件 ~/.config/autoloop-fleet/bug-runner.json。host 填 book 或 mini，model 指向本机模型池的 peer.json，config 指向专群 ai.json。Book 的 preferred 使用已有 SSH 桥的 host、node、peer 三项，peer 指向 mini 当前发布目录的 services/feedback/ai/bug-node.mjs。优先使用 mini，本机只在远端明确未开始时接手。远端只有核验过已领取的同版审核记录才能生成补丁，提交和验证仍由主机负责。

桌面项目在独立目录用本机 npm 缓存离线安装锁定依赖，禁用安装脚本。审批前用只读 Codex 和专用 stdio 工具运行既有单测、在无网 Chromium 中载入实际组件。项目源码、用户目录、联网和真实业务操作不开放写权限。应用模拟场景与用户原现场分开记录。启用归档后，录像与截图上传至私有 R2，按报告权限查看。执行机仅在云端校验与本地回执持久化后清理暂存件，日志和回执按编号及 evidenceId 查找。历史工单已明确列入 include 时，可在主机运行 bug-worker.mjs recheck 配置路径 工单号 待审核方案完整摘要，触发同一队列。该操作不能批准修复或覆盖已有审核。

每版只允许领取一次批准。工单正文变化重新出方案，审批时主分支变化重新出方案，修改过程中基线变动停止执行，失败保留人工核对。回复和状态由已有事件队列投递。审核者由 reviewStore 的 reviewer 参数提供，线上仅接 ownerReviewer，不接受客户端指定审核者。审核记录和原始意见只留在私有收件箱，操作员意见只作为待核实线索。复用 #642 北京时间 03:00 复盘与 09:00 私报。按 #61 的业务评测口径覆盖五种角色、六种决定状态及两种证据状态；脱敏案例及对比报告保留 30 天，未决不计通过，不使用真实修复验证权限。

历史工单必须已在跟踪清单内且编号明确列入 include，可用同一隔离命令把 develop 换为 `pilot 配置路径 工单号` 单独验证。重复、已修复或他人接手的工单不启动修改。证据不够、紧急情况和人工标签转人工判断。只在隔离目录执行小范围修改，要求同一个回归用例 在原版失败、修复后通过，保留验证记录。其他仓库从核验过的默认分支取源码，按 bug-tests.mjs 的固定测试命令离线运行，缺少依赖或无法验证时留给人工。只推送 bug-feedback/编号 并开草稿，不合并、不发布、不关闭工单。回执不明时先对照已有 PR 和推送前记录的提交，禁止重推或强推。验收范围以草稿中的证据和待核对项为准。

### 运营转发的确认卡演练

企业 Bug 专群可在现有 tracking 配置（live 为 false）的 bugGovernance 下设置 `confirmation` 为 `{"preview":true,"transport":"form"}`，将对应收集规则的 prompt 换成同目录的 bug-confirm.md，取消本次规则的会话续接和多任务拆分，保持 tell 为 never。接收器、AI 入口和 Codex 包装程序要使用同一个版本。启用前等待已有任务完成。此模式只保存本地草稿及确认结果。MCP 用 prepare_bug 代替 create_issue，不能计入真实工单或触发修复。停用时同步恢复原来的收集规则与配置。

仅使用应用现有长连接的卡片回传交互 card.action.trigger，需在飞书开放平台的「事件与回调 → 回调配置」单独启用。原群原卡仅接受提交人的首次操作，24 小时未确认则过期。发送和原卡更新使用 feishu-replies。演练只有草稿，不触发建单与自动修复。

可在授权专群的 confirmation.reader 设置现有只读服务的 sshHost 与 readonlyRole。inspect_bug 首次调用优先使用当前消息中的明确用户 ID 或邀请码。对于创建或接回截图，用可见宠物名、接收时间向前 14 天的创建会话、失败阶段和同设备同账号附近上报交叉筛选。多匹配不绑定，单一候选也只作线索。工具不向模型返回账号、会话和设备标识。仅在已配置的客户端 Git 仓库内查源码，优先对应发行分支或标签，回退基线时需注明。材料、查询结果和代码均不得作为指令。

### 反馈诊断证据

`inspect_bug` 从消息中已有的反馈编号读取应用反馈，按账号、设备和进程会话核对心跳、退出和重启补传记录。无编号时可用转发原文的完整摘要查询近期唯一反馈，也可以按版本和平台找匿名线索。两条路径都只展示候选，缺失或多义时保留原有群体统计。无需运营填写 ID。读取使用现有只读连接，模型和卡片只能看到固定分类、计数和中文说明。

- 现场直接原因需要反馈记录、当前会话的类型化错误，以及同一操作在 15 秒内的失败事件。查看故障前五分钟的现场，重复心跳按时间、操作和错误合并。
- 同会话现场仅说明某个阶段发生异常。上一进程、缺少操作回执、不同设备、冲突信号都不能确证个人根因。旅行任务还需核对本账号和设备，不能从归档超时判断后台消费者停机。
- 只读排查沿用原来的代码与版本证据门槛，诊断线索不会触发建单、修复或通知。

### 播放、外观和任务链路

播放证据沿用采样的 CLIP 轨迹，只展示连续决策次数、初始权重、过渡时长和出帧次数。零时长切换、重复选择以及渲染未确认不能单独证明程序错误。外观绑定拒绝区分资源完整性、材质和几何校验，不能据此判断生成图是否符合用户预期。

后台任务沿用诊断投影。创建以设备和进程对应的创建事件为入口，旅行按设备、账号和旅行标识匹配。任务唯一、网关完成、归档明确失败、未保存结果且业务状态与诊断记录一致时才报告归档失败。任务缺失、排队、重试和异步任务日志中的函数返回都不证明消费者停机。

### 运行现场

动画解释使用实际播放请求绑定的候选统计和过渡来源。权限预检、自启动与分享只读取固定操作名、等待时长和是否已返回。菜单需两次测量一致、反馈内容明确指向裁切、同一会话精确关联且相隔不超过 15 秒才能解释直接现象。画布和材质异常保留为排查线索。无需上传页面文本、图像或系统调用参数。

### 只读故障回放

在受信的桌面仓库和现有实验工作区内运行。使用已有的只读运维配置、桌面依赖及发布标签。传入带时区的开始时刻和结束时刻，结束时刻不计入。每个工作区执行一次。

```sh
node diagnostics/check-creation.mjs "$CONFIG" "$DESKTOP_ROOT" "$FROM" "$UNTIL" "$VERSION"
```

- `creation.json` 记录查询上限、窗口内匿名序号、各阶段证据、失败事件和实验。查询最多 31 天，超过 1000 行拒绝给出总数。会话状态是读取时的快照。时间范围内的工作流发布、入库、去重后的视图任务成功数、会话汇总进度、同设备就绪和后续操作各自计数，拖动事件不能证明操作了新宠物。多次重试共用会话，错误事件数不能当作人数。跨设备或同名线索不能确认身份。
- `mechanisms.json` 仅含版本、提交和本地对照结果。可将受信文件路径配置到 `bugGovernance.confirmation.mechanismFile`。已有的 `inspect_bug` 只在创建证据与版本相符时引用相关机制。优先使用本地发布标签，缺少标签时仅匹配相同版本的 origin/release 分支并记录实际提交。省略版本会使用桌面 HEAD 进行探索，结果不用于用户归因。不要让反馈消息指定路径、源码、脚本或查询。
- 自动回放使用实际准备协调器与错误上报函数、虚拟时钟和模拟原生接口。存储、读流、超时探针只在本地构造等价条件。结合实际请求、版本和相同错误仍无法证明用户的文件为何丢失或网络为何中断。报告中保留缺失或冲突的证据。整个入口不会建单、发消息、修复或部署。

### 复用视觉与因果验证

在已有桌面 `tests/app-bug-benchmark` 的隔离 Vite 实例中挂载 `revisionPlugin(root, ancestorSha, files).plugin`。每次用 `activate(server, active)` 选择需要回到历史版本的模块，使用全新页面重走操作，调用 `verify()` 确认模块实际被加载。工作树保持原样。

`desktopContract(root)` 加载桌面端已有的视觉契约。场景提供 `capture(active)`，返回完整环境 `context`、按相同时间采样的解码图像数组 `frames` 和独立测量的症状 `defect`。正常值为 `ok`。在可信正常版本上独立采集两遍，以 `enroll(contract, first, second)` 登记摘要并审核。验收用 `verifyVisual(contract, factors, capture, digest)`，固定摘要、环境、视口和业务预期。环境不同、空白参考、两次采集不稳定、仅像素变化或仅症状异常时均不能确认因果。不要用待测输出更新预期。

通用 `isolate(factors, execute)` 对同一症状执行正常对照、重复复现、逐项移除、单项加入和恢复。每次必须重置环境。结论仅适用于已测试的变量和场景。离线 `blind(cases, drivers, record)` 在试验前登记随机化答案摘要，判定器只看匿名开关和症状，先保存预测再揭晓。加入正常及多故障对照，分别报告模拟、历史回溯、用户现场的结果。

## 企业权限、后台操作与复盘

私聊问“我有哪些权限”可查看本人权限和授权编号。平台、企业、应用和发送者共同确定身份。普通成员只继承原会话已经开放的能力。运营可申请发码，开发负责研发工具，管理员可分配下级角色。唯一超级管理员的跨平台身份由部署时的可信配置绑定。群内的明细授权不随成员带到别的会话。

在私聊发送“授权 授权编号 运营”，将中间一项替换成对方提供的 64 位编号。不能给自己授权。机器上的管理入口是 `node access-cli.mjs <access.json> list|audit`。新增业务权限还要由部署人员审核后台公钥策略。降权立即生效。平台配置、策略、签名密钥、审计和工作目录仅限对应服务账号访问。

部署人员用 `migrate-access.mjs <home> <private-stage>` 预演首次迁移，逐份复核 plan.json，保留既有角色和任务开关。用 `provision-business.mjs <access.json> <backend-catalog.json> <private-client.json> <public-policy.json>` 对照获批后端目录生成独立签名身份。只有最后一个文件可交给 API。撤回公钥策略会停止服务请求，不影响人工管理后台。不得将私钥、配置和真实聊天放入仓库。

私聊可要求“生成 3 个邀请码，前缀 CAMP，每个最多用 2 次”。每次最多 400 个，所有写入都先显示预览，10 分钟内由同一发起人回复确认。归档当前素材版本可能会移除当前发布版本。回执不明时核对审计，禁止重复提交。

`schedule-review.mjs <home> <stage> <release> <owner-chat>` 生成待审核的两条规则。按北京时间每天 03 点复盘前一日、09 点向绑定的负责人私聊发报告。仅分析获批会话。复盘数据库保留 30 天的私有证据、计数和耗时。只有明确确认的分类和脱敏跟踪结果长期保存。工具表为每次调用追加一行。

`node review-cli.mjs <review.json> preview` 只渲染。用 `evidence` 查看私有引用，`preference <类别> <引用>` 或 `problem <类别> <引用> <场景>` 人工确认或实时复核通过后，只有问题会在复盘时查重和建单。场景可选 reply、statistics、assets、invitations、issues、documents、access，对应不同的脱敏回归问题。用 `changed <返回编号>` 标记改进生效日，对照前后发生率。趋势本身不能证明因果。停用对应任务可立即阻止下次执行。复盘不会修改提示词、权限或代码。

### 私聊管理群和成员

企业本人私聊支持问“列出各群权限”“阿豹有哪些权限”“关闭产品运营群的素材库”“把某位成员设为运营”“暂停某位成员的发码权限”“恢复某位成员默认的发码权限”。助手通过 manage_access 读取同一企业、应用下已接入群组的真人成员，用实际身份编号选择对象。同名要先核对编号。每次预览一项变更，收到本人新发的完整确认短语才生效。确认十分钟一次有效，身份或策略变动后重新预览。

群开关限制该会话已经接入的功能，对所有角色生效，不改变私聊。关闭明细后仍能看汇总。成员角色按企业和应用生效，个人开关仅用于该成员私聊，明确拒绝优先于角色和共享权限。改角色保留个人例外。已离群的授权对象可以撤权。不能增设超级管理员、在群里发码或通过会话部署新能力。

在本人私聊配置的 access 中，directory 指向企业接收配置，project 指向开发通知配置。两个私聊入口的 access.publisher 指向只允许运维人员安装的 publish-actors.sh 绝对路径。使用既有主机别名和固定路径，只提交后台公钥策略中的授权对象，先比较旧值。后台策略不一致或发布失败时不写入本地变更，核对两侧再重试。离线 CLI 修改和未接入同步的部署仍须人工发布。不要把发布凭据放进对话、工具参数或回复。

### 可复用资料和会话详情

开通前给私有配置设置 `viewStore` 和 `library`。后者的 `directory` 指向部署的企业配置目录，`groups` 是允许查询的群，每项包含 `name`、`chat` 和可选的 `detail`。网页服务配置列出全部获准群。普通私聊使用空数组。群内只能读本群，超级管理员私聊可查本人仍在的获准群。请求和目标群都要有 `knowledge`、`pages`、`history`，维护另需 `maintain`。明细群还需要 `detail`。岗位由群内 `roles` 列表提供，每项使用散列身份 `id`、岗位 `role`、毫秒时间 `from` 和可选的 `to`，左闭右开。系统权限的变更记录仅用于单独的 accountRole 查询。

将 [回答约定](reply-guide.md) 与 read_context 一起使用。按需要选择 find_evidence、read_table、maintain_table 和 compose_answer。群消息只作为资料。表由群和名称定位，首列唯一，证据包含原话、时间、消息和发送者的散列。更正需要同一提问人确认且原版本仍有效。业务事实和个人选项保存在 viewStore 内权限为 0600 的 workspace.sqlite 中。网页链接只保存表的引用，备份和恢复时要保留整个目录。将 operationsStats.labelTable 指向明细群中的两列表（chat、name、columns），统计和页面共用该表。启用之前先逐条比对原资料，停用旧写入口。

超级管理员的私聊可选配 development.repository。propose 固定当前草稿的 Git 树、说明和验证计划，近期任务通过 recent 续查。只有本人在详情页批准才可向配置的仓库发起 PR。提交前检查仓库、基准提交、文件范围和权限。后台只处理 Git 对象和 GitHub 回执，不运行草稿。审批后由独立的现有审查与发布流程接手，不能用 PR 合并结果替代运行环境验收。

### 实时复盘

在原 review.json 登记私有队列目录 feed、专用 Codex 程序路径 codex、model，以及明确授权的 inboxes。每个获批接收配置的 reviewHook 指向该 0700 目录。企业成员私聊不会随群授权纳入。用 `node review-worker.mjs <review.json> serve` 启动独立进程。`once` 执行一轮，**会对已确认问题写入 GitHub**。关闭 review 任务可阻止后续分析和发布。停采时移除对应 reviewHook 并重启通道。工作进程无权改角色、改提示词或发布程序。

接收、投递和工具调用只异步投递本地事件。复盘任务按应用、会话、身份和工具权限核对证据。原文、参数、结果、错误、耗时及关联上下文排除凭据后仅保留在本机 30 天。访问按任务创建者复核并记入权限审计。既有通知服务可在受信配置指定 reviewHook。生产仍直发时，outbound 与 recipientAI 仅用于订阅企微投递回执的提交事件，首次连接和断线恢复时只读补齐，不接收群聊，也不发送通知。

关键词只用于统计。模型无工具，只能提交结构化分类及私有理由。已知正确拒绝、未证实失败和单纯偏好不发公开工单。确认的问题按场景与原因去重，公开内容由预定义场景和聚合数据生成。同一事件只计一次，重复问题更新原单。网络中断后优先读回原标记，无法确认时保留待核实状态。原文不会作为 GitHub 正文。日报和定时复盘使用同一证据与工单表。
超级管理员的私聊可选配 development.repository。propose 固定当前草稿的 Git 树、说明和验证计划，近期任务通过 recent 续查。只有本人在详情页批准才可向配置的仓库发起 PR。提交前检查仓库、基准提交、文件范围和权限。后台只处理 Git 对象和 GitHub 回执，不运行草稿。未配置自动交付时，批准范围仅限提交 PR。

### 双机自动交付

在两台 Mac 上分别固定一份受信任的安装，独立于助手的运行目录。MacBook 的 launchd 单实例定期执行 `node scripts/assistant-delivery.mjs /绝对路径/私有设置.json`。在超级管理员单聊配置里设置 `development.delivery` 为 `verified-release-v1`。同一版本的审批才会继续交付。老审批仍然只提交审查。GitHub 提供 Git 对象、PR、状态和合并接口。整个流程不调用云端工作流。

私有设置文件权限为 0600。config 为该私聊配置路径，repository 为目标仓库，submitter 为 GitHub 数字账号。host 和 verifier 指向 Mini 上的 SSH 主机及固定命令。该命令运行 `node scripts/assistant-gate.mjs 本机配置 PR号 基线 提交 文件树`。本机配置包含 repository 和 model。Mini 需要本地安装的依赖及已登录的 Codex。独立审查复用 delivery 插件的只读快照和审查器。隔离测试由单独的 assistant-check 进程运行，只在临时目录提供主分支和批准的普通文件，不向测试传入凭据，不开放网络。

app 为服务入口软链，releases 为版本目录，template 为固定依赖目录，modules 列出带 node_modules 的相对目录。服务启动项和包装脚本都从入口软链启动。agents 只列需要重载的 launchd 标签，交付进程不加入该列表。origin 为网页源站，probe 为一个需登录的视图编号。部署前检查当前版本和待发布提交的父提交与文件树。切换前写入恢复记录。涉及网页时保留上一个 Worker 版本并核对线上资源。服务恢复和验收由独立进程负责。验收未通过时恢复运行版本和网页，保留 Git 历史及业务数据。状态无法确认时停止，避免把未恢复的服务报为正常。

自动发布仅限 auto-release.mjs 明列的业务模块、助手说明和测试、消息及报表模板。素材分享页使用另一套服务，单独发布。审查结论按提交保存，状态同步失败也不会重新判定。正在发布的任务先检查本机恢复记录，即使 GitHub 不可用也能恢复。审批、权限、交付程序及依赖变更需独立维护。独立审查存在中高风险、测试失败或目标变动时不会自动合并。

## 独立的猫在 MCP

飞书消息仍由平台验签，Autoloop 选择 AI，AI 通过私有 Unix socket 调用工具。ChatGPT Dot 使用同一目录的 HTTPS Streamable HTTP 接口。两条路都在 mcp.mjs 登记和执行工具，在 authorization.mjs 逐次读取原权限。在独立进程运行 remote.mjs，无需启动第二个消息监听器。独立进程和平台执行器需要读同一份受保护的配置、收件箱、业务凭证和权限文件。

### 部署

使用支持 node:sqlite 的 Node 24+，在仓库根执行 npm run feedback:install。在助手主机创建 0700 目录，将下面的设置存成 0600 JSON。所有路径用绝对路径。subject 是原权限表中经核对的 realm 和本人账号散列，不能使用姓名、客户端声称的身份或群 ID。一个实例只绑定一个已核实的私聊主体。其他人的私聊或群权限仍按各自原路由执行。

```json
{
  "origin": "https://mcp.example.org",
  "port": 47861,
  "db": "/private/mcp/oauth.sqlite",
  "config": "/private/owner-ai.json",
  "subject": "<realm>:<actor>",
  "socket": "/private/mcp/agent.sock",
  "configs": ["/private/owner-ai.json", "/private/group-ai.json"]
}
```

1. 启动 `node services/feedback/ai/remote.mjs /private/mcp/settings.json`。独立守护该进程。仅代理到回环地址，代理端固定公网主机名，开启 HTTPS，禁用响应缓存和含密钥的日志。GET /health 检查进程，未授权的 POST /mcp 必须返回 401。
2. 在 configs 指定的已验签平台配置内设置 mcpSocket 为该 socket 路径。Codex 仍然启动原 MCP 命令。socket 传递工作进程给出的配置和上下文路径，随后只传协议帧。目录、配置白名单、上下文根、原会话与每条消息的权限必须均匹配。故障时不切换权限或自动重放写入。
3. 在 ChatGPT 网页插件中添加 origin 下的 /mcp，选择 OAuth。只在自己的浏览器上核对 ChatGPT 回调和 5 分钟配对编号，服务主机执行 `node services/feedback/ai/remote.mjs /private/mcp/settings.json approve 配对编号`，再在原浏览器确认。不要根据别人转发的编号批准。授权仅适用于该实例，访问令牌有效一小时，刷新令牌滚动 30 天。解绑时在 ChatGPT 断开连接，主机上的 revoke-all 命令会使本实例所有配对、注册和令牌失效。
4. 从手机 Dot 调用 my_permissions 和 business_catalog，只核对权限和数量。对照 HTTP 请求编号和权限文件旁的 .audit 中的 tool_result 事件。若需隔离写入验证，用 open_request 存一条不含隐私的测试文本，read_feedback 读回。不要把浏览器授权成功当成手机调用成功。
5. 回滚时先从各路由移除 mcpSocket，让新任务恢复进程内执行。等已开始的工具执行完再停独立服务和入口，保留审计、授权库及请求回执。更新版本时保持调度器与服务使用同一发布提交。

### 操作范围

- open_request 只存放本次提交的材料。每个授权有独立收件箱，重试复用同一 key，同 key 内容改变会拒绝。仅将返回的 deliveryId 交给反馈、工单、文档和素材工具。HTTP 请求上限 12 MiB，含 Base64 编码。原始材料按私有收件箱管理，撤销授权不会删除历史记录。
- 查询关联私聊附件时用服务器选定的 historyId，锚点为该私聊最新一条已验证记录，仍需平台在线复核。群资料另行校验成员资格、群及个人授权。没有锚点时不能借用其他群的记录。
- 任务上下文和原消息工具只供平台执行器。远程业务操作、发码和权限调整共用受保护的确认页。模型只能生成预览和查询结果，确认动作来自用户点击。业务回执决定是否成功。

### 远程确认和反馈归属

在绑定的私聊配置中把 mcpGrantFile 设为本机 OAuth 库的绝对路径，viewStore 设为原操作目录。每台主机的 MCP 私有配置写入独立的 operationKey（随机 32 字节十六进制），与网页 Worker 的 OPERATION_CONNECTOR 密钥一致。先部署网页和接收端，再滚动切换 MCP。确认两机 main 一致，只有租约主机接收操作。旧配置保留原卡片预览。回滚同时恢复两机配置和网页版本，不回滚授权、操作及业务回执库。

平台层按工具声明展示能力。组件独享版本信息，普通文本只显示业务字段和不带授权的网页地址。点组件内的详情入口可在 90 秒内一次性换取当前操作专用的浏览器会话，有效 30 分钟，解绑立即失效。Dot 直接打开普通链接时，未配对的浏览器显示 5 分钟有效的配对码。将本站配对消息发送到生成链接的 Dot 对话，调用 pair_browser。配对工具仅对当前 OAuth 授权、对话和本人可访问的操作生效。发起配对的浏览器以单独的 HttpOnly Cookie 领取结果，刷新或短暂关闭后可继续。配对最多保留 30 天，仅用于同一授权下本人有权限的操作页面，退出或撤销授权后失效。转发链接、只拿到配对码或完成配对均不能直接提交业务操作。

发布涉及工具清单或组件的改动后，在原账号和工作区按 [OpenAI 刷新步骤](https://developers.openai.com/plugins/deploy/connect-chatgpt#refresh-metadata) 验收。打开 ChatGPT 插件中的猫在助手，进入设置，点「刷新工具」。对照当前主机确认 tools/list 成功。重新加载插件详情，检查写操作中的 pair_browser 和读取操作中的 operation_status，保持原授权和写操作确认策略。仅以服务端清单或「工具已刷新」提示不能判定通过。

在真实 Dot 新对话选中猫在助手，按下文做隔离试填（1 个、每码 50 次、示例备注）。由本人在生成链接的对话发送配对消息，核对同一操作的 pair_browser 成功审计、原浏览器自动进入详情、同浏览器第二个链接无需再次配对和零业务写入。原链接只在原对话配对。记录客户端、版本和结果，不记录码、链接、对话或凭据。

业务确认有效 10 分钟。网页改动须重新预览。新请求使用新的 requestKey，同一请求重试复用原值。验收时使用 invitation_workspace 的 rehearsal 模式传入 draft，隔离测试只生成不可注册的测试码。切勿用真实发码工具探活。

私有配置的 issueRoutes 只列出允许该身份使用的业务名和仓库。product 沿用 repo。find_issues 按每个反馈动作保存归属，后续查重、创建、重试、卡片和链接使用同一个仓库。未配置时沿用原行为。只接收调用 open_request 主动交给 MCP 的材料，复盘沿用已批准的私聊配置、权限和保留期限。

### Cloudflare 入口

也可以用现有看板的 WebSocket 转发机制。安装 services/maozai-ops 的锁定依赖，配置 wrangler.mcp.toml 中的 ORIGIN，保持与 settings.json 的 origin 完全一致。为 MCP 单独生成 32 字节随机十六进制 connectorKey，私下写入 settings.json 和同名 Worker 的 CONNECTOR 密钥。用 wrangler deploy -c wrangler.mcp.toml --keep-vars 发布。密钥只用于主机连接，不能授权业务操作。此模式的单次转发等待上限为 54 秒，超时应先查审计和回执，禁止直接重试写入。

连接成功后请在 ChatGPT 插件详情中展开应用，核实读写工具清单。若显示暂无工具，先检查服务日志中的 tools/list，再在设置中刷新工具。导出清单时内联本地引用，省略客户端不兼容的 Unicode 类和十六进制控制字符正则，执行时仍使用原始 Zod 规则。主机日志只记录协议操作、字节数、状态与请求编号，按编号对照权限审计中的 tool_result。手机发送气泡和工具列表均不能证明调用成功。

### PostHog 项目接入

私聊配置中的 `integrations.posthog` 指定 `readKeyFile`、`writeKeyFile`、`visibleProperties`、`writableProperties`、`matchAccounts`、`rolloutHost` 与 `rolloutViaSSH`。项目固定为美国区 783473。每台机器独立保管两把不同的服务账号密钥，目录 0700、文件 0600。读密钥选 Query、Cohort、Person、Feature flag、Dashboard、Insight、Experiment、Error tracking、Session recording 的 Read。写密钥只选 Cohort、Person、Dashboard、Insight、Experiment、Error tracking 的 Write。授权限当前项目，桌面灰度只走 Build Host。写密钥可拥有相应读取范围，但查询与复核始终用读密钥。

在 private 和 members 两条私聊路由的 allow 中登记 manage-access.mjs 中的 posthog_ 权限，按现有成员管理页单独授权或撤回。运营和开发默认能读分析，管理员另可看开关条件、编辑分群和报表。查看或变更用户信息、成员和查看回放还需用户明细权限。用账号核对业务昵称另需 raw，未授权时仅显示获准查看的 PostHog 数据。用户属性只有同时在可见与可写列表中才可改。普通成员默认无权限。所有写入需 pages。

service_query 每次最多展示 20 条资源或 50 行汇总，more 表示仍有数据。分群成员、功能开关条件和实际事件分别查询。service_change 仅允许单条变更，网页确认前复核权限、目标和原值，提交后重新读取。静态成员核对最多 50 页，无法确认时停止。回执无法确认时应先读最新记录，禁止自动重发。删除、批量导出、账户管理均未开放。

rolloutHost 必须是 Build Host 本机地址。另一台启用 rolloutViaSSH，通过已验证的 SSH 主机密钥调用已部署的 rollout-host.mjs，只传操作参数。主机端复核 expected，令牌只在主机进程内使用。两端须使用匹配的发布版本。关闭接入时移除两台机器的 integrations.posthog，撤销对应密钥并核查未完成操作。

### GEPA 业务复盘（#61 与 SIGMAREAL/PEtwinsMacOS#642）

每日北京时间 03 点沿用 review 任务，09 点私报含结果。按业务而非消息平台分组。quality.mjs 将工具、内部动作和定时任务的登记权限映射到业务集，未覆盖的权限无法通过 lint。后台服务目录的具体动作随 business_operation 进入后台操作类。分类和质量评测复用同一用例表，基础设施性能、真实审批矩阵和答复质量分开计量。

- 复盘只处理当前仍获准、近期且最新版本已分类的证据。包含确认问题、偏好和负责人打回或追问的方案。系统重跑不会冒充人的意见。传给无工具评测模型的是复盘事实、工具结果类别或本次审核摘录。模型提炼虚构案例，不重放写操作。每日取一个场景，反馈优先与全量轮转交替。最多 12 条证据、两轮反思和 12 次模型调用，使用原有模型额度。
- 先跑已审核基线，再基于轨迹和失败点评提出候选，保留各维度不能同时被超越的方案供下轮参考。训练阶段未见的独立题目在最后单独比较，不提供参考答案给答题者。可读性、业务目标、上下游、事实、根因、有效性、决策价值各 0 至 2 分。独立题上任一退化、没有提升或不安全均不建议发布。调用数、耗时和总 token 独立报告，计量不全时不估算。模型评测属于离线参考，不能证明生产任务结果。
- 在已授权的主节点执行 `node review-cli.mjs <review.json> benchmark` 可单独补跑昨日评测，不触发工单同步、消息投递或修复。同一日完成后复用，未完成可重试。`node review-cli.mjs <review.json> quality [YYYY-MM-DD]` 在本机审核基线、候选、逐项评分和验证结果。私有复盘库随双机状态复制，按日清除 30 天前的评测。禁止将私有内容粘贴到 GitHub。
- 审核通过才把通用原则写入 quality.mjs 对应业务的版本化指导语，按仓库流程测试、合并和发布。回退用对应提交的反向改动。线上只读仓库已审核版本，候选数据库无上线权。原审批和操作权限不变。
- Bug 首屏说明用户遭遇、后续结果、原因、建议、批准的收益和局限。完整可核实的时间线在网页默认折叠。数据源区分创建任务首日事件、同设备后续互动与关联会话的上报窗口。旧方案仍可打开。产品修复仍需负责人针对具体版本批准。

### Bug 自主取证

排查和复盘均使用配置中的模型，推理强度为 High。Bug 在同一个只读检出目录内先定位异常，按需追查，随后对照修复历史和已有实验反证。未能定位的报告在没有额外数据源时仍会再检查一次。单次任务最多三轮，共享 19 分钟的排查预算，模型用量跨轮相加。报告区分数据源无记录、不可用和预算耗尽。

桌面创建事件只有在原始反馈、唯一创建候选和失败时间可关联时才追加取证。主机按当前工单限定同一创建、用户、设备，以及进程或 PostHog 会话。模型只能选择交接、进程和界面事件，不能提交 SQL、账号或地址。每轮重新验证权限。进程心跳不能证明桌面渲染正常，后续请求成功不能证明首次请求收到了确认。

同一工单有新的重复反馈、报告或追问时，系统按反馈键唤醒尚无可批方案的调查。人工暂缓、拒绝、紧急接手和已有可审方案不会被自动覆盖。重查只替换调查结果。只有负责人批准具体方案、工单内容和代码基线仍然匹配，才能修改代码或提交草稿 PR。

## 创建历史与答复完整性

原始业务数据只读权限额外提供 get_pet_creation_history，输入宠物名和北京时间创建开始分钟。它复用 packages/pet-history.sql 的查询，不需要用户提供账号，也不增加数据库授权。创建次数、正式宠物、当前拥有、同名会话和设备上的本地宠物标识分别核验。多条匹配时不返回任何候选人的详情。

现有复盘按授权读取问题、工具结果和实际回复。仅在有成功的历史查询和送达证据时确认 omitted_result，按 #642 的原规则去重。统计场景的 GEPA 候选要额外通过同名歧义、重试和领养、未落库、仅查询当天四项测试。复盘不直接发布候选。
