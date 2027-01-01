# 平台接入

中台仍只负责路由和调度。平台把已验证的消息交给 [反馈服务](../services/feedback/README.md)。业务只产生 [A2UI](../packages/a2ui/design.mjs) 视图，平台负责渲染和确认回执。网页也复用同一份模板和组件定义。

| 平台 | 接入 | 展示与权限 |
| --- | --- | --- |
| [飞书](feishu/README.md) | feedback/receiver.mjs + feedback/ai/main.mjs | 原生卡片、表格、表单和进度。保留企业、私聊、固定群、仅提及和运营明细的边界 |
| [Slack](slack/README.md) | feedback/socket.mjs | Block Kit。固定工作区、机器人和频道，按已配置的文档提供方读取链接 |
| 企业微信 | [通知投递](../services/notifications/index.mjs) | 仅发送，通知为 Markdown，日报和周报为原生报表卡。需随 API 显式切换 |

## 配置

每个机器人使用独立私有配置，现有 eventType 和状态目录不变。显式配置 platform 和 grants 后，能力必须同时满足平台清单、授权和相应工具配置。比如在已绑定频道的 Slack 配置中增加下列字段即可只保留反馈读取与回答，关闭未授权的可选工具配置。

```json
{"platform":"slack","grants":["receive","send","feedback"]}
```

另加 issues 才能创建 Issue。documents.platform 选择文档提供方，旧值默认飞书。企业应用可用范围、群成员校验、访问令牌、用户身份、只读数据库角色及原会话授权依然有效。只有旧配置可按已有功能推导权限，新增平台不得在业务中按名称分支。

新接入在 platforms 下新建同名目录，提交 platform.json 和 ports.mjs，声明支持的能力和输入事件类型。提供 render 与接收入口 start 或 connect，仅投递的适配器提供 post。禁止跨平台引入实现或让业务直连平台接口。执行 npm run feedback:install、npm run lint、npm run test:feedback 和 npm run test:quick。插件安装名保留在 ~/.agent-autoloop/plugins 下，各适配器使用独立冻结目录。

## 企微投递

[本机通知服务](../services/notifications/README.md) 通过私有 Unix socket 接收后端的单条投递，复用 send 授权和 A2UI 渲染。平台层保管两个目标。签发后台链接、写投递结果和重试由后端负责。合并代码不会启用生产发送。

### 对话组件与文本

[平台展示适配](core/interaction.mjs)为远程 MCP 客户端提供可读正文和可交互组件。业务层只生成经校验的操作状态，组件和网页共用[操作字段](../packages/a2ui/operation.mjs)。确认能力仅交给已授权的交互组件，正文里的详情地址不代表授权。客户端不能渲染组件时仍可阅读字段、表格及业务链接。飞书原生卡片继续按原消息核对回调。
