# GitHub 组织和个人仓库事件

在自有 Cloudflare 账号部署独立 Worker。用私有设置提供 ORG_ID、ORG_LOGIN、SIGNING_KEY 和 STREAM_KEY。两个密钥分别独立生成 32 字节随机值并转成十六进制。签名密钥只给 GitHub 组织 Webhook 和 Worker。连接密钥只给本机和 Worker。不要提交密钥。

1. 在 [PR 通知](../../plugins/github-pr-notify/README.md) 的私有配置启用 catalog。先保留原定时检查，核实每个仓库的投递成功后改为每天对账一次。接入期间保留原游标、查询名单和权限文件。
2. 使用 npm ci 安装本目录依赖。在已有的 github-pr 来源添加一条规则，使用原检查程序、同组、同一 maxActive 为 1 的 Agent。只为 watch.ping、watch.repository.* 和 watch.pull_request.opened 唤醒检查。群通知仍只处理原 pull_request.opened 类型。
3. 用 Node 24 及以上运行 node connector.mjs /绝对路径/私有配置.json。私有文件为 0600 的 JSON 对象，url 为 Worker 的 wss 地址加 /stream，secret 为连接密钥，config 为通知配置的绝对路径。连接器仅向通知配置中的本机中台地址上报。双机部署时，在两台的 services 中使用同名服务，args 为 `["@app/services/github-watch/connector.mjs", "/绝对路径/私有配置.json"]`。仅持有租约的主机启动连接器，停用独立的旧实例。
4. 组织 Webhook 使用 HTTPS /events、JSON、开启 TLS 验证，订阅 repository、push、pull_request、pull_request_review、pull_request_review_comment。可选 issue_comment，只处理关联 PR 的评论。使用 GitHub 的 ping 核验连接，无须创建测试仓库或发群消息。

5. 个人仓库各建一个 HTTPS `/events/<数字仓库ID>` Webhook，JSON、启用 TLS 验证，只订阅 `pull_request`。每仓库单独生成 32 字节随机密钥并转成十六进制。Worker 密文变量 `PERSONAL_HOOKS` 为 JSON 对象，键是数字仓库 ID 字符串，值为 `{"owner":123,"repo":"账号/仓库名","key":"该仓库的密钥"}`。连接器私有配置的 `personal` 用相同结构但去掉 key。仓库还须在原通知名单中。转移或改名后重新核对权限和名单。
6. 每个个人仓库首次 ping 应返回 204，不会生成任务。新建 PR 返回 202，同一仓库同一 PR 的重复投递只触发一次。其他 PR 动作不唤醒检查。全部核验完后将原检查规则改为 `17 4 * * *`（Asia/Shanghai），保留事件规则和原游标。每日补查和实时通知共用同一份去重记录。

验签后仅保存投递编号、组织和仓库标识、事件类型、PR 编号及提交版本。中台确认接收且双机模式完成持久化后删除队列中的记录，断线重连时续传。相同投递编号由中台去重。群消息走原有的授权、分支过滤和发送规则。定时检查能补查仓库和新增 PR，其他事件若在 GitHub 端投递失败，需在 Webhook 投递记录中重投。停止接入时先停用该 Webhook，等队列处理完后停止连接器，移除对应事件规则。

## 专群 Bug 联动

在 Worker 密文变量 BUG_REPOSITORIES 中按数字仓库 ID 登记 repo、owner 和 base。已有个人仓库复用 PERSONAL_HOOKS 的签名密钥。组织的普通 PR 仍走原入口，给参与 Bug 的组织仓库增加独立的 /events/<数字仓库ID> 订阅，使用该条目专属的随机 key，仅处理 Bug 事件。旧的 bugBase 配置继续兼容。

两台机器连接器的 personal 映射均配置 repo、owner、bugConfig（专群 AI 配置绝对路径），不放签名密钥。先核对两台机器的专群仓库清单和 bug.changed 规则，然后给上述仓库级 Webhook 订阅 issues、issue_comment、pull_request_review、check_run、check_suite、status、push 和 pull_request。其他仓库保持原订阅。

Worker 只提取工单号、关联 PR 号和检查提交号。主分支只处理含工单引用的修复提交。连接器仅在本地跟踪清单命中时提交变更，沿用 GitHub 投递号去重。已授权的专群来源确认路由并持久化后再确认投递。人工登记发布或验收也触发核对。日常查询与草稿流程保持独立。队列数据库和原有消息去重记录跟随主机同步。
