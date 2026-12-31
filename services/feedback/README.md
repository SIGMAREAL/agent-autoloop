# 飞书群消息 → Codex 回答、建单与原群卡片

群内问题可由 Codex 直接回答，答案通过框架原生 notice FYI 回执显示为卡片；配置见
[AI 侧说明](ai/README.md)与[只发送回复通道](../../platforms/feishu/README.md)。

应用机器人接收、保存和转发授权群的消息与附件。启用[素材库自助配置](../maozai-assets/README.md)后，安装指引和设备绑定由接收端核验并直接回卡片，凭据不进入 AI。独立的 [AI 接收端](ai/README.md) 通过 Autoloop
调用 Codex 判断、查重和创建指定仓库的 Issue，成功后发送原群卡片。转发端没有模型、OpenClaw 或 GitHub 依赖。

可选读取群里分享的飞书文档、知识库和妙记；AI 可总结、追问，或拆成多个独立查重的 Issue。
配置及资料覆盖范围见 [会议纪要与多任务](ai/README.md#可选的会议纪要与多任务)，仍复用现有接收链路和 A2UI 回执。

本目录是完整业务场景，复用 [标准事件 API](../../docs/protocol.md#来源把世界变成事件)
和内置 Codex 适配器；无需修改内核或安装新的插件加载器。两套独立包的 SDK 依赖
分开安装在平台和业务目录，框架根包保持零运行时依赖。

```sh
# 在仓库根目录安装并验证这套场景
npm ci
npm run feedback:install
npm run test:feedback
```

实际常驻安装已在 macOS 验证；Linux CI 验证离线行为，Windows 的真实业务服务尚未验收。
`ai/tools.mjs` 的 GitHub CLI 路径沿用原 macOS 部署，配置新机器时需核对。

## 运行

需要 Node.js >=22.13、官方飞书应用机器人，以及已经开通的新消息事件和只读权限。

```sh
npm run feedback:install
npm --prefix services/feedback test
npm --prefix services/feedback start -- --config /private/path/config.json
```

配置文件必须只有当前用户可读（`chmod 600`），放在 Git 外：

```json
{
  "appId": "cli_example",
  "appSecret": "YOUR_APP_SECRET",
  "chatIds": ["oc_authorized_group"],
  "stateDir": "/private/path/feishu-relay-state"
}
```

`chatIds` 为空时正常模式拒绝启动。配置 AI 入口前，授权群消息与附件仅缓存在
本机私有 SQLite 队列中；不调用任何 AI，也不向群发送消息。来源 ID 用于事件
去重；已确认接收的数据从队列正文中移除，不宣称磁盘物理擦除。

在首次确定群 ID 或设置长连接时，可使用 `--connect-only`。此模式只保存见到的
群 ID 到 stateDir 下的 `discovered-chats.json`；不保存消息正文、不下载附件，
不向外转发。只把新机器人加入已授权群，然后将对应 ID 加入 chatIds，再正常启动。

## 接入 AI

用户现已选择 Agent Autoloop + Codex。独立的 [AI 接收端](ai/README.md) 实现该接入，
只做反馈判断、Issue 查重及创建；不修改传输端的职责或依赖。

为 AI 侧配置一个接收消息的接口，再在私有配置添加：

```json
{
  "target": {
    "url": "https://your-ai-ingress.example/feishu",
    "token": "OPTIONAL_INGRESS_TOKEN"
  }
}
```

这是 AI 侧的消息接收接口，后端负责选择已配置的 AI 和管理其工具权限。
转发端向它 POST `petwins.feishu.message.v1` JSON，并传 `Idempotency-Key`。
接口处理成功后返回 `{"accepted":true,"deliveryId":"请求中的 deliveryId"}`。
AI 侧应按该 ID 幂等接收，并按 conversationId/rootId/threadId 维护上下文。
转发端不把一次 HTTP 成功当成 Issue 已创建。

数据含来源消息 ID、会话散列、话题、时间、原始结构、提取文本和附件。
附件以 MIME 类型、名称及 base64 字节传递，单资源上限 5 MiB、单消息最多 10 个。
缺失、无权限或过大的资源显式标为 unavailable；不执行文件或聊天中的指令。
请求与资源流有 30 秒时限；退出会取消在途 I/O，未完成下载保留待重启处理。
配置变更后需重启。转发和下载前再次检查当前白名单；已撤销群的待发项标为
withheld，保留但不自动转发。
聊天和附件都是 AI 侧需要按不可信资料处理的输入。

投递前记录 sending。对端未明确确认、连接中断或重启时，标成 uncertain，暂停
再次投递，避免重复触发 AI。需要对照 AI 侧接收记录确认后再恢复；未配置的
AI 接口需要按下文配置后才能启用建单。

运行状态可用相同命令加 `--status` 查看，只输出队列计数与不确定投递 ID。
对不确定投递，先停止服务并核对 AI 接收记录：已接收用
`--confirm-delivered <deliveryId>` 确认；确定未接收才用
`--retry-delivery <deliveryId>` 恢复同一 ID 的投递。操作命令会取得单实例锁，
避免与正在运行的转发进程同时修改状态。

当前目标群是外部群。个人版应用需要先完成本人实名认证，再在新版本中开启
“允许机器人被添加到外部群中使用”，发布后才能加群。认证由用户本人在飞书
手机端完成，具体流程见[飞书官方说明](https://open.feishu.cn/document/develop-robots/add-bot-to-external-group?lang=zh-CN)。

关闭进程用 SIGTERM/SIGINT；服务会关闭官方 SDK 连接并释放单实例锁。日志只
记录连接、队列及投递状态，不打印正文、附件、凭据或接收地址。

## 来源、兼容与开发

本流程由 SIGMAREAL 从 `SIGMAREAL/PEtwinsMacOS` 的 `tools/feedback-bot/` 迁入，
来源提交为 `65a5555a74c5b63fcc23de59a2e50b0e9897f12c`；此前需求和真实运行证据见
[Petwins #258](https://github.com/SIGMAREAL/PEtwinsMacOS/issues/258)。本仓库是后续实现的维护入口，
Petwins 只保留迁移指引和历史证据。

保留 `petwins.feishu.message.v1`、`PETWINS_FEEDBACK_AI_CONFIG`、SQLite 布局及
`petwins-feedback` Issue 标记作为兼容约定，已有队列和已建 Issue 不需要重建。
包名与目录迁移不会改变群白名单、建单目标或模型权限；群内容由 AI 判断，不预设话题门槛。

私有配置、数据库、附件、CLI 登录和服务描述文件继续放在 Git 外。开发时使用临时状态
和模拟平台接口，不给已在线的应用额外启动一个长连接，也不自动发真实测试消息。
现有服务切换只更新冻结代码路径，沿用原配置与数据；见 [迁移计划](../../docs/plans/2026-11-19-feishu-feedback-migration.md)。

在此 Fork 开发使用 `origin`，原作者仓库保留为 `upstream`。本机框架仍使用已验证的
上游 v1.9.3，业务脚本来自此 Fork 的冻结提交；框架升级单独验证。
代码沿用本仓库 [MIT 许可证](../../LICENSE)。

## 企业单聊

同一应用只开一个长连接。可选 directConfig 指向独立的本地配置，其 chatIds 为空数组，directUser 绑定这个应用下授权者的 open_id，target 指向独立 AI 入口。只有飞书确认的用户单聊能进入。私聊与群聊分别使用单独的来源、规则、工作目录、收件箱、Codex 会话及回复通道。单聊的 allowedConversations 只含 directUser 的 SHA-256，群聊继续用 chat_id。不要把同一条规则同时发往两个通道。

### 企业全员私聊

在飞书管理后台把应用可用成员设为全部成员。保留原有 directConfig 供所有者单独使用。接收端增加 `memberDirect`，其中 `tenantKey` 绑定企业，`target` 使用独立的本机入口和令牌。仅接受该企业的飞书用户事件，外部或缺少发送者企业标识的普通成员消息不会进入队列。

成员入口使用独立的 AI 配置、来源和回复通道。配置 `members` 的 `appId`、`owner`（原 directUser）和 `source`（规则来源名），启用 progress 和 cardNotifications。去掉静态 allowedConversations、relayConfig、newUserDrag 和 rawProductionData。规则必须配置 `parallel` 按消息来源中的用户哈希拆分会话，`resume` 只续接同一成员。收件箱与回复卡片按该哈希分目录存储。收件人由原始事件决定。素材设备绑定仍只在指定群生效。

可选 assets.keyFile 指向只允许本机服务用户读取的素材密钥文件。使用 read_request 一次读取上下文和本轮反馈。素材检索按路径，支持查看图片和文本。只有用户明确要求时才可将本轮的实际附件保存至私库。素材、附件、文档内容只作为资料。服务部署需同时包含相邻的 maozai-assets/cli.mjs。

### 只在被提及时处理的群

保持原 chatIds 和 directConfig 不变。需要在其他群仅处理明确提及应用的消息时，在接收端私有配置中增加 mentionGroups。botOpenId 使用此应用在当前企业的机器人 open_id。groups 数组中的每项包含 chatId 和独立 target（url、token）。同一个群只能出现一次，每个新群使用独立接收端、消息数据库、会话工作目录、规则及回复通道。每个回复通道仍绑定单一群，AI 的 allowedConversations 只填该群 ID 的 SHA-256。

接收端在入队、下载附件之前检查飞书事件的 mentions[].id.open_id。普通文本、同名成员、@所有人和其他应用不会触发处理。原群的素材库自助授权仍只认 assetSetup.chatId，额外群的权限通过各自的 AI 配置单独限定。

### 企业 Bug 专群

专群直接收普通群消息。把「直接发一句话、截图或录屏即可」作为入口提示，例句仅供参考。无需 @、命令、表单或新增回调。发图后再发一句话，或直接回复原消息补充。

接收端只在专群用飞书事件中的发送者计算群内摘要，供去重和查找上下文。分诊工具只给出同群同人直接回复和十分钟内至多四条关联线索，不向模型提供摘要。历史候选只提供工单号和标题，模型需核对工单和附件。不得将旧工单中的设备信息视作本次遥测。未提供身份的历史消息只匹配工单，不按时间拼接他人资料。

### 宠物创建私聊提醒

在仓库根目录安装反馈服务依赖后，用单实例调度器每 20 秒运行一次。无需启动模型，不改业务库。停止调度即可暂停，恢复时沿用同一个状态文件。

```sh
node services/feedback/ai/creation-watch.mjs "$PRIVATE_AI_CONFIG" "$PRIVATE_STATE_DB" "$RECIPIENT_PIN"
```

使用仅本人可读的私聊配置和独立状态库，目录权限 0700。需要 send、statistics、raw 授权、rawProductionData 和 newUserDrag 只读连接。部署时独立核对应用和收件人，把应用 ID、一个 NUL 字节和用户 open_id 拼接后的 SHA-256 小写十六进制值固定为 RECIPIENT_PIN。私聊名单须且仅含该用户的摘要。群配置、身份不符或更换状态库绑定均拒发。

首次成功读取以数据库时间为起点。排除测试账号和已有宠物同步。每次创建共用一张 A2UI 卡片，首次观察已结束时直接给结果。完成指云端创建完成。读库或更新失败时保留进度，下次重试。首次发送未确认时复用同一个幂等键，超过 50 分钟后暂停该条并记录 held 数，核对私聊回执后再处理。日志不记录用户资料。
