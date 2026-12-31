# 平台接入

中台仍只负责路由和调度。平台把已验证的消息交给 [反馈服务](../services/feedback/README.md)。业务只产生 [A2UI](../packages/a2ui/design.mjs) 视图，平台负责渲染和确认回执。网页也复用同一份模板和组件定义。

| 平台 | 接入 | 展示与权限 |
| --- | --- | --- |
| [飞书](feishu/README.md) | feedback/receiver.mjs + feedback/ai/main.mjs | 原生卡片、表格、表单和进度。保留企业、私聊、固定群、仅提及和运营明细的边界 |
| [Slack](slack/README.md) | feedback/socket.mjs | Block Kit。固定工作区、机器人和频道，按已配置的文档提供方读取链接 |
| 企业微信 | [通知投递](../services/notifications/index.mjs) | 仅发送，通知为 Markdown，日报和周报为原生报表卡。当前未切换生产 |

## 配置

每个机器人使用独立私有配置，现有 eventType 和状态目录不变。显式配置 platform 和 grants 后，能力必须同时满足平台清单、授权和相应工具配置。比如在已绑定频道的 Slack 配置中增加下列字段即可只保留反馈读取与回答，关闭未授权的可选工具配置。

```json
{"platform":"slack","grants":["receive","send","feedback"]}
```

另加 issues 才能创建 Issue。documents.platform 选择文档提供方，旧值默认飞书。企业应用可用范围、群成员校验、访问令牌、用户身份、只读数据库角色及原会话授权依然有效。只有旧配置可按已有功能推导权限，新增平台不得在业务中按名称分支。

新接入在 platforms 下新建同名目录，提交 platform.json 和 ports.mjs，声明支持的能力和输入事件类型。提供 render 与接收入口 start 或 connect，仅投递的适配器提供 post。禁止跨平台引入实现或让业务直连平台接口。执行 npm run feedback:install、npm run lint、npm run test:feedback 和 npm run test:quick。插件安装名保留在 ~/.agent-autoloop/plugins 下，各适配器使用独立冻结目录。

## 企微后续切换

由后端按原投递记录逐条调用 deliver(config,event,destinationId)。私有配置的 platform 为 wecom，grants 只含 send，destinations 存放分开的 webhook，routes 按事件列出允许的目标，adminOrigin 固定为获准的 HTTPS 后台源。创建通知可投递运营和审核群，邮件审核、日报及周报只发运营群。每次只处理一个目标。消息包含 type、title、message 和可选的 url，报表需要 url 和 metrics 数组，每项有 label 与 value。

快捷登录链接仍由后台签发。不向模型、页面或日志传递密钥。仅在收到明确成功回执后由后台完成该条投递。后端 QA 验收前保持直发，不在机器人主机启动企微发送器。切换时同一条记录只能有一个发送方。
