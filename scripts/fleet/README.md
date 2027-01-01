# 两台 Mac 的助手服务

两台 Mac 使用同一份已验收的提交。只有租约持有者运行中台、MCP、平台接收器及业务服务。双方都可连接当前执行池。升级、接管和上线都由宿主进程负责，内核继续使用原有事实日志。

## 部署边界

- 在两台 Mac 登录相同信任范围的专用用户，各自配置 Git SSH、GitHub API、飞书应用身份和本地 AI。个人登录凭据留在本机。两台机器需要互通 Tailscale。用本机的 Node 26、npm 和 git，不需要 GitHub Actions。
- 仲裁器使用 services/feedback/ai/fleet 下的 Workers Free 兼容配置。用 Wrangler 部署并各自设置 BOOK_KEY、MINI_KEY。两台主机向同一对象续租，按序写入端到端加密的增量队列。主密钥只在两台机器上保留。执行池仍仅监听 Tailscale 地址并核对对端证书。配置文件权限 0600，目录 0700，证书到期前在两台机器上一起替换。
- 安装时使用同一份一致性快照初始化双方的 hub.db 和 base/seed.db，配套 master.key、rules.json 和各服务配置。所有数据库读写进程在备机上保持关闭。副本按顺序追上事实日志，并使用 SQLite 备份接口复制小库。分叉尾部会保留为 hub.db.retired-*，从共同基线恢复。切勿直接把两个节点上各自的写入混合。
- 监督器读取本机的私有 JSON。node 和 other 分别是 book 与 mini 中的一方和另一方，home 为用户主目录，base 为独立发布目录，db 为中台库。address、peerAddress 和 addresses 为双方的 Tailscale IPv4，syncPort 为双向 TLS 端口。证书在 ~/.config/autoloop-fleet 下，文件名为节点名加 .pem，本机私钥为 .key。url 和 secret 指向仲裁器和本机令牌，server 与 peer 沿用执行池配置。services 是 name、args 的数组，@app 替换为固定发布目录。health 列出本机需要检查的端口与路径。
- base/repo 是单独的 Git 克隆，origin 指向受信的组织仓库，base/versions 与 base/logs 预先创建。首次运行 node scripts/fleet/release.mjs <base>，在两机验证 ready.json 一致后设置 running.json，current 链接指向对应的 versions/<完整提交号>。旧服务停止且取消登录自启动后，才可启动监督器。先启用原数据主机，等另一台状态同步完成再做接管测试。
- launchd 常驻运行 node <base>/current/scripts/fleet/supervisor.mjs <配置文件>，每 300 秒运行一次 node <base>/current/scripts/fleet/release.mjs <base>。运行时版本、锁文件依赖、校验结果和发布目录均在本机维护。不要让旧的单机发布器同时改写 app 链接。仲裁器协议的变动需要单独滚动部署。

## 验收与故障处理

运行 node <base>/current/scripts/fleet/supervisor.mjs <配置文件> status。检查 at 仍在刷新、leader 仅一台、running 与 expected 相同、备机 epoch 与 term 相同且 lastSync 持续刷新。发布程序核对 main、构建、测试并记录文件摘要。两机都准备好才切换。执行池拒绝版本不匹配的客户端。新版本启动后前三分钟内，监督器报告健康失败会让仲裁器回到上个版本。无法启动监督器自身时需人工恢复上个已验证目录。

租约时长 60 秒，每轮间隔 8 秒。主机在距上次续租开始 39 秒后自行停止服务。备机先应用云端日志，游标追平才能接管。仲裁不可用时停止接单以免双写。两台都离线期间，由消息平台决定是否重投。已接收的消息与结果经过远端提交才确认。平台尚未送达的消息依赖平台重投。第三方副作用缺少确认时，必须先核对记录，禁止无条件重放。

测试时先确认执行池空闲，停一侧的监督器与该侧子进程，核实另一侧获得新代次且能够执行只读任务。再恢复前者，等待同步，反向重复上述操作。无需关闭机器上的其他应用。

## 可靠交付

先部署同仓库的仲裁 Worker，再更新两台主机。首次迁移由原主机写入双方共同 seed.db 之后的增量，备机追平后才可接管。写入第一批后不可直接回滚至不认识游标的版本。新增业务必须使用中台事件编号、结果协议及确认机制。可变业务状态须在 replica.mjs 明确登记。宿主进程通过 IPC 等待持久化，子进程拿不到云端授权。

- 飞书与 Slack 先保存通过路由校验的收件箱，成功后确认。中台在返回领单、写入和回执前等待云端提交。MCP 复用业务身份、授权、审批和原有操作标识。独立运行的企微和宠物通知仍使用各自已部署的业务回执与队列。
- Durable Object 按租约、会话和批次游标串行追加，加密前压缩，密文的认证数据绑定批次号。只有两台机器均确认的旧批次才可清理。断网时 outbox.bin 保留同一批密文，重投不会重复提交。offset.json 必须与本地数据库一同保存，禁止手工调高游标。
- 启动时先补齐缺口。原分叉留在本地，定期检查能精确还原的正常完成回执。只有执行身份及结果摘要一致才允许通过原接口补交。平台及外部服务无法证明成败时仍需核实。
- 监控 status.json 的 cursor、durable、failed、lastSync 和控制器日志。单批密文超过 12 MiB、无法鉴权或额度耗尽时拒绝确认，保留待提交记录。勿删除待提交数据、切换至付费计划或跳过确认。两台均离线时本机长连接无法代平台接收新消息。
