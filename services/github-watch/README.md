# GitHub 组织事件

在自有 Cloudflare 账号部署独立 Worker。用私有设置提供 ORG_ID、ORG_LOGIN、SIGNING_KEY 和 STREAM_KEY。两个密钥分别独立生成 32 字节随机值并转成十六进制。签名密钥只给 GitHub 组织 Webhook 和 Worker。连接密钥只给本机和 Worker。不要提交密钥。

1. 在 [PR 通知](../../plugins/github-pr-notify/README.md) 的私有配置启用 catalog。保留定时检查。接入期间保留原游标、查询名单和权限文件。
2. 使用 npm ci 安装本目录依赖。在已有的 github-pr 来源添加一条规则，使用原检查程序、同组、同一 maxActive 为 1 的 Agent。只为 watch.ping、watch.repository.* 和 watch.pull_request.opened 唤醒检查。群通知仍只处理原 pull_request.opened 类型。
3. 用 Node 24 及以上运行 node connector.mjs /绝对路径/私有配置.json。私有文件为 0600 的 JSON 对象，url 为 Worker 的 wss 地址加 /stream，secret 为连接密钥，config 为通知配置的绝对路径。连接器仅向通知配置中的本机中台地址上报。主机重启后由进程管理器重启同一实例。
4. 组织 Webhook 使用 HTTPS /events、JSON、开启 TLS 验证，订阅 repository、push、pull_request、pull_request_review、pull_request_review_comment。可选 issue_comment，只处理关联 PR 的评论。使用 GitHub 的 ping 核验连接，无须创建测试仓库或发群消息。

验签后仅保存投递编号、组织和仓库标识、事件类型、PR 编号及提交版本。中台确认接收后删除队列中的记录，断线重连时续传。相同投递编号由中台去重。群消息走原有的授权、分支过滤和发送规则。定时检查能补查仓库和新增 PR，其他事件若在 GitHub 端投递失败，需在 Webhook 投递记录中重投。停止接入时先停用该 Webhook，等队列处理完后停止连接器，移除对应事件规则。
