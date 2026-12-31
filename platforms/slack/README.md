# Slack 反馈与运营问答

把配置频道里的真人文字和原附件交给现有 Codex，由它回答问题、只读查询业务数据、查重或创建脱敏 GitHub Issue。复用飞书场景的私有 Inbox、MCP 工具、写入恢复和 A2UI 资料；Slack 的接收与回卡只在外围适配，两个通道使用独立状态和会话。

消息通过官方 Bolt Socket Mode 接收，无需公网回调。原消息先存入私有 incoming，再下载有大小限制的原附件并写入 Inbox；重连事件按工作区、频道及原消息时间戳去重。不把是否提及机器人或关键词当作预筛选规则。只监听可信配置中的工作区与频道，排除机器人消息。

## 准备与授权

安装官方 Slack CLI 并运行 `slack login --no-prompt`。把生成的 `/slackauthticket 参数` 作为一行纯文本在 Slack 执行，批准开发工具授权后，将 challenge code 交给 CLI。不要把指令以代码消息或多行消息发送。

使用本目录 manifest 创建并安装应用；CLI 项目链接到正确工作区和 app ID，原应用要本地运行时使用 local 环境。机器人至少需要 chat:write、频道消息/基本信息只读、文件只读和成员基本信息只读；已有的管理连接可负责创建频道及邀请机器人。应用加入私密频道后才能收到该频道消息。凭据与实际工作区、频道标识保存在部署者私有配置，不提交到仓库。

`npm run feedback:install` 安装完整固定依赖。运行 `node services/feedback/socket.mjs --config /private/slack-ai.json`；AI 配置复用反馈场景字段，另外指定 `eventType: slack.feedback` 及 slack 的 teamId、channelId、botUserId、credentialsFile。credentialsFile 是 0600 的 JSON，包含 SLACK_BOT_TOKEN 与 SLACK_APP_TOKEN；stateDir 独立于飞书。allowedConversations 为 SHA256(slack:teamId:channelId)。

新增本规则和对应只发送通道后，使用 `agent-autoloop check` 校验并加载。Agent 沿用现有 Codex 包装器，配置路径指向本规则的 AI 配置，确保 eventType 对应的每条消息留下真实决策。公开 Issue 始终脱敏，私密频道的数据展示范围由可信规则指定；不复制飞书会话历史或主动转发原群数据。

## 卡片与验收

本目录的回复插件（安装到 `~/.agent-autoloop/plugins/slack-replies/`）使用同一套官方 A2UI 1.0 资料，转换成 Slack Block Kit；GitHub 超链接、作者头像、时间和普通表格保持结构。超过平台单条限制时按原顺序分成多条，不静默截断。

本地测试使用临时状态和假 Slack API，不操作线上频道。上线验收必须验证配置频道里真实消息的接收、处理和实际可见回复；仅安装应用或启动进程不算已上线。
