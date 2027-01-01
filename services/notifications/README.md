宠物创建的飞书私聊提醒使用[独立事件队列和监听进程](creation/README.md)，不使用下面的企微转发服务。

# 本机通知服务

在 API 所在 Linux 主机部署经过审核的 agent-autoloop 版本。需要 Node 24、systemd 和独立的 petwins-notifications 系统用户。在固定版本仓库根目录先执行 npm --prefix packages/a2ui ci --ignore-scripts 安装渲染依赖。示例单元使用 /opt/agent-autoloop 和 /opt/node24/bin/node。只有服务与受信任的 API 应能访问套接字。先在隔离环境确认容器身份可以访问 0700 目录和 0600 套接字。不可放宽为公共读写。宿主重启后先确认服务就绪再启动容器。

## 切换

1. 在主机的 /etc/petwins-notifications/targets.json 配置以下字段。目录 0700，文件 root 0600。两个占位符分别取自正在服务的运营群和审核群配置。密钥不要进入 Git、命令参数、日志或 API 挂载目录。

```json
{
  "platform": "wecom",
  "grants": ["send"],
  "adminOrigin": "https://admin.petwins.site",
  "destinations": { "ops": "<运营群地址>", "review": "<审核群地址>" },
  "routes": {
    "creation_started": ["ops", "review"],
    "mail_reply_review_required": ["ops"],
    "daily": ["ops"],
    "weekly": ["ops"]
  }
}
```

2. 后端 QA 通过并进入发布窗口后，由操作员安装并启动同目录的 systemd 单元。不要独立运行第二个实例。通过 curl --unix-socket /run/petwins-notifications/notify.sock http://localhost/v1/readiness 核对两组摘要和后台源。检查本身不会发送。后端显式 API 发布先运行 --plan，指定新 SHA 和 --ops-relay-destination-key，值取 ops。核对新旧版本和两组摘要后再执行同一发布。
3. API 只读挂载运行目录。每个 POST /v1/notifications 提交一项任务的一个目标。服务不轮询、不补发、不保留正文或签名链接。仅由活动 API 消费任务。核对下一条正常投递的回执和原群消息，未确认前不要销毁旧版本。回滚先停止消费、核对处理中和未入账记录，再恢复旧版本。直发版本看不到本服务的防重记录。

## 异常回执

明确拒绝会释放记录，交由 API 重试。网络中断、响应不完整或发送中崩溃可能已经送达。相同任务、渠道和类型再投时返回 409，避免重复发群。已成功的重放直接返回原成功回执。

如持续返回 409，停止服务并备份 /var/lib/petwins-notifications/receipts.sqlite。使用 sqlite3 查看 SELECT id,channel,kind,created FROM receipts WHERE status='pending'; 对照后台任务、对应群及时间核实。仅对已核实的单行按 id、channel、kind 和 status='pending' 四项限定操作。已送达改为 delivered，确认未送达才删除该行。无法确认的保留。核对变更行数，重启服务后由原 API 重试。保留状态目录跨版本使用。

## 推送权限

受管任务必须配置 `authority`，其中 `file` 指向仅服务账号可读的策略文件，`job` 为企微的 `wecom` 或创建私聊的 `creation`。服务器仅接收任务所需的创建者身份、私聊路由和这一个任务的权限投影。授权文件只读挂载，单独挂载仅服务账号可追加的 `<file>.audit`。启动及每次发送都重新核对创建者、任务启用状态和发送权。撤权时更新服务所在主机的策略，目录挂载可原子替换文件。原有目标绑定和发送范围仍须通过检查。

## 企微投递复盘

保留原发送进程。由数据库部署人员对已核对的生产库执行 `psql -X -v ON_ERROR_STOP=1 -f services/notifications/wecom/install.sql` 一次。只在企微投递记录提交时发送空通知。事务回滚不会发送，通知里没有业务正文、账号或凭据。

复盘进程在原有 SSH 链路内使用 `petwins_autoloop_readonly` 登录，先 LISTEN 再补读投递表。实时信号只唤醒原只读查询，重连时通过已有记录补齐，消息、工具与企微通知共用去重及留存策略。确认进程记录 listening 和 commit 后核对投递记录数。停用时先关闭复盘配置的 outbound 并重启复盘进程，再执行同目录的 uninstall.sql。不会撤销已发送的通知。
