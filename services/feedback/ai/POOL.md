# 云端调度和多台 Mac 执行 Codex

服务支持三种现有部署方式。未指定 `AGENT_FEEDBACK_PEER` 时由本机执行。旧 SSH 配置继续使用原桥接。新配置只含调度端私有 Unix socket 路径，两台 Mac 都主动连到同一个 WSS 地址。调度端既能放在服务器上，也可先放在有可达地址的 Mac 上。后一种方式仍受这台 Mac 休眠影响。

```mermaid
flowchart LR
  Chat[飞书或 Slack] --> Hub[中台持久队列]
  Hub --> W[中心接单程序和业务回执]
  W --> P[执行池]
  P -->|已建立的双向连接| A[Mac mini Codex]
  P -->|已建立的双向连接| B[MacBook Codex]
  A -->|请求经原连接回传| W
  B -->|请求经原连接回传| W
  W -->|私有 socket| M[MCP 权限与审计]
  Dot[手机或网页 Dot] --> E[Cloudflare]
  E -->|HTTPS| M
  M --> Data[业务服务]
```

## 运行边界

- 中台现有 worker 保管持久任务、通道、上下文和回执。池只管理本次尝试，进程退出就断开连接，由原中台决定后续处理。规则、事项、组、Agent 的并发限制继续生效。
- 一台 Mac 同时接一轮。新任务按节点清单顺序选空闲节点。上次节点有空时优先续接会话。换节点会从当前事件和授权上下文开新会话，旧电脑的 Codex 聊天文件不会同步。
- 没有空位时先按到达顺序等候，默认 30 秒，最多 128 个待分配请求。超时或只读阶段断网会返回 75，由中台留队并按现有冷却时间重试。只有显式配置的候补才可接手。模型 API 需要单独的已授权适配器。
- 每 10 秒检查连接。节点断线后停止本机子进程并重连。每次分配有独立编号，过期帧、重复节点、跨节点身份会被拒绝。可设置 `maxLoadPerCore`，按一分钟负载除以逻辑核数，每五秒更新一次，超出时停止接新单。
- 执行端只运行本机指定的 Codex 和只读沙箱，工具请求都回到本次任务原有的 MCP。节点能看到提示词、授权工具结果和本机会话，必须使用可信机器。节点不持有平台令牌、业务库凭据或中台密钥。需要分开信任范围时，按范围部署独立的池和 socket。
- 在可能写入后断线会返回 76。包装进程异常退出且缺少最终核对记录时也会暂停自动重试。收到告警应核对业务审计与目标记录，再决定是否重新执行。分布式连接本身无法保证外部系统只写一次。

## 私有配置和本地验收

使用 Node 24 以上版本。仓库根目录执行 `npm ci --ignore-scripts` 和 `npm run feedback:install`。下面的命令均在仓库根目录执行。每个配置文件由服务用户持有、权限 0600，socket 放在独立的 0700 目录内。不把密钥写入命令行或仓库。每台机器各生成一次 32 字节随机密钥，编码为 64 位小写十六进制。下列占位符必须替换。

调度端的 `pool.json` 示例

```json
{
  "port": 3381,
  "socket": "/srv/private/pool.sock",
  "waitMs": 30000,
  "nodes": [
    { "id": "mini", "token": "<mini 的密钥>" },
    { "id": "book", "token": "<book 的密钥>" }
  ]
}
```

```sh
node services/feedback/ai/pool-server.mjs /srv/private/pool.json
node services/feedback/ai/pool-server.mjs /srv/private/pool.json status
```

第二条命令在另一个终端执行。它从本机私有 socket 显示空闲、运行中、暂停接单、离线的节点以及等候数。日志按 run、节点和本次分配编号关联，不记录任务内容。默认只监听 127.0.0.1。反向代理只允许精确路径 `/v1/executors`，提供 TLS，转发 WebSocket Upgrade、Authorization 和 X-Node-Id，空闲超时至少 60 秒。不要暴露调度端的 Unix socket 或中台管理接口。

也可直接在调度机的 Tailscale 地址提供 TLS。此时无需反向代理。在调度端 pool.json 增加 `"tls":{"address":"100.64.0.10","certFile":"/srv/private/pool.crt","keyFile":"/srv/private/pool.key"}`，用本机实际的 Tailscale IPv4 地址和包含该 IP 的证书。监听地址仅允许 100.64.0.0/10 内的单个地址。节点使用 `wss://100.64.0.10:3381/v1/executors`，私有证书需在节点设置 `caFile` 指向受信任的证书文件。只分发公开证书，私钥始终留在中心。文件权限均为 0600。证书轮换时需同步更新节点信任文件。

每台 Mac 的 `node.json` 示例，另一台改为 book 和它自己的密钥。首次验证负载分流前可以省略 maxLoadPerCore。

```json
{
  "url": "wss://scheduler.example.org/v1/executors",
  "id": "mini",
  "token": "<mini 的密钥>",
  "peerFile": "/Users/runner/private/peer.json",
  "maxLoadPerCore": 1.5
}
```

`peer.json` 只在本机保管，指向独立工作目录和已登录的 Codex 可执行文件。

```json
{ "cwd": "/Users/runner/empty", "codexProgram": "/usr/local/bin/codex" }
```

```sh
node services/feedback/ai/pool-node.mjs /Users/runner/private/node.json
```

调度端和节点也可同机试运行。仅本机回环允许 `ws://127.0.0.1:3381/v1/executors`。两台 Mac 无需互相访问。没有云服务器时，调度端也能放在常开的 mini 上，用可信专网内的 TLS 地址供 MacBook 连接。停止节点前先等在跑任务完成。替换密钥时更新这台机器和调度端的私有配置，排空后重启对应服务。

## 路由和迁移

1. 保留原中台和助手数据的完整一致性备份。先在隔离环境恢复规则、收件箱、OAuth 数据库和权限文件，核对工作目录、时区、工具路径、上下文根目录、服务账号和权限。如果规则沿用旧 Mac 的绝对路径，先在候选配置中改成中心机上的有效路径。
2. 中心接单程序使用独立 worker 名称，配置 `worker.capacity` 至少 2。每台 Mac 不用再运行一份接收器。给各 AI 配置填相同的 `mcpSocket`，把各配置文件的绝对路径加入中心 MCP 的 `configs`，并设置对应的 `socket`。这个 socket 和执行池的 socket 必须不同。
3. 仅在中心机生成私有候选包。plan 中 accounts 的键为原始 Agent 名，值为对应私有 AI 配置路径。工具只转换显式列出的只读 Codex 路由，兼容 stage-dual 生成的配对。权限、渠道和未选路由保持原样。

```json
{
  "worker": "central",
  "socket": "/srv/private/pool.sock",
  "rules": "/srv/private/old-rules.json",
  "accounts": { "assistant": "/srv/private/assistant-ai.json" }
}
```

```sh
node scripts/stage-pool.mjs /srv/private/plan.json /srv/private/candidate
```

4. 可选的 Dot 直连回源模式保留原 `ORIGIN`、OAuth 身份和数据库。给 Cloudflare 配置独立的 HTTPS 源站 `MCP_ORIGIN`（只填 origin），另设独立密钥 `ORIGIN_SECRET`。中心 MCP 配置相同的 `originSecret` 并移除 `connectorKey`。源站代理只把 MCP 和 OAuth 允许的路径转到本机 MCP 端口，保留 X-Origin-Key，禁止日志记录凭据。任意一侧密钥不匹配时拒绝请求。回源失败不会通过原连接重发。未设置这两个变量时继续使用原有连接。
5. 先在隔离环境验证两台节点在线、双任务并发、单节点离线、恢复、权限拒绝、断线写入保护和两台 Mac 都不在线时的 Dot 查询。确认后再排空旧服务，做最终一致性备份，停旧接收器后启用新接收器。任何时候只允许一个接收器消费同一来源。回退时先停新服务，核验已写入记录、未完成任务和新授权变化，使用最新一致状态恢复原配置。禁止把两个独立的 SQLite 数据目录双向覆盖。

本地回归使用临时密钥、回环端口、模拟的 Codex 可执行文件和真实的 MCP 传输，无需生产权限。

```sh
node --test --test-concurrency=1 tests/dual-route.test.ts tests/codex-bridge.test.ts services/feedback/ai/test/{pool,bridge,remote}.test.mjs
```
