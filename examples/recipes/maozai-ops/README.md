# 猫在运营视图

飞书问答插件可选的独立网页客户端。AI 在 get_operations_stats 的 view 里选择指标、分组、图表和 A2UI 模块。运营页从服务端接收 A2UI 1.0 消息，通过官方 Core 绑定数据，使用 Kumo 渲染。主程序无新增依赖。

## 部署

1. 先在仓库根目录运行 `npm run feedback:install`。本目录执行 `npm ci --legacy-peer-deps && npm test && npm run build`。A2UI 依赖 Zod 3，Kumo 的可选 Zod 4 工具未启用。
2. 使用 wrangler 部署本目录。把高强度随机生成的 64 位十六进制连接密钥写入 Worker 的 CONNECTOR secret。在本机私有 JSON 中配置 key、configDir（包含 enterprise.json 和 enterprise-ops-ai.json）、store（独立私有目录）。在机器人主机持续运行 `node service.mjs <配置文件>`。出站连接只传递受限的查看、登录和保存请求，不提供 SQL 接口。
3. 把 enterprise 系列 AI 配置的 viewStore 设为同一个 store，安装更新后的飞书卡片适配器，使用新版本的 Codex 包装器。首次打开需在飞书确认登录。群链接按当前群成员复核，私聊链接绑定原本人。完整数据只在原运营群授权下提供。
4. 登录会话保留 30 天，退出即撤销。固定链接只保存视图定义，按相对日期或明确指定的时间重新查询。可见页面每两分钟自动刷新。保存另一个视图不修改原链接。查询错误不显示旧数据或伪造零值。

本地目录保留视图定义和会话数据库，发布期间不能替换此目录。若迁移域名，同步修改 Worker、浏览器目录地址、机器人链接及飞书适配器的精确白名单。回滚时先恢复原包装器和适配器，再移除 viewStore 并停用独立连接。

### 新手引导路径

开通前在企业 AI 私有配置中指定 `onboardingKeyFile` 和 `viewStore`。密钥仅保留在助手主机的私有文件，PostHog 访问限制为 Petwins 项目 783473 的 query:read。不要把密钥写入命令行、视图、飞书或 Worker。安装运营问答指令中关于 onboarding 的段落。重新启动运营页连接，让它读入企业运营配置。

问答使用 get_operations_stats 的 onboarding=true 模式，默认近 7 个北京时间自然日。服务器用固定查询读取生产环境实际页面，不接收任意 SQL。按 PostHog 身份去重，按人选时段内最后完成的一次，未完成取最后活动的一次。页面去向只算最后一次访问后的下一页。由于部分流程从中途开始或跨分支，后一步的到达人数可能比上一步多。主动退出和 30 分钟无活动单列。匿名身份没有可靠的学校归属。
