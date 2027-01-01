# 新 PR 发到飞书群

由 GitHub Webhook 唤醒检查，每天补查一次；配置 viewStore 后，首个 PR 立即发卡，此后按创建时间在同一张卡片内追加 30 分钟内的 PR，跨仓库合并展示。新 PR（含草稿）创建即通知，卡片保留最新 10 条通知，点击编号查看 PR，底部链接可查全部记录。首次发现时已经合并的 PR 只记入详情页。已通知的 PR 状态变化会同步原卡，并按变化时间进入对应的 30 分钟窗口。每个窗口内同一 PR 只占一行，标题修改不产生新通知，超过 14 天仅更新详情页。未配置 viewStore 时仍逐条发送。不调用模型，不读 PR 代码，不创建飞书事件监听。

```mermaid
flowchart LR
  W[组织和个人仓库 Webhook] --> B[验签和持久队列]
  B --> P[命令 Agent: poll]
  C[每日对账] --> P
  G[GitHub API / gh] --> P
  P -->|稳定事件编号| H[中台持久队列]
  H --> N[命令 Agent: notify]
  N -->|FYI 回执| F[只发送通道]
  F -->|lark-cli / bot| L[指定飞书群]
```

首次成功读取每个仓库只建立基线，不补发历史 PR。此后包括草稿、两次检查之间已关闭的 PR；重新打开、推送、评论不发。暂时故障保留游标，下次接着查；来源确认已持久化才推进游标。中台仍用自己的队列、重派和卡片送达记录；飞书发送使用同一卡片编号的幂等键，不能承诺跨外部平台故障的绝对一次送达。

## 安装与配置

需要 Node 24+、已登录 github.com 的 `gh`、已配置机器人 profile 的 `lark-cli`。机器人须在目标群，有发送消息权限。读取仓库的权限由 gh 登录决定；群消息使用 bot 身份。

插件使用本目录与安装在本目录 `node_modules` 中的共享 A2UI 包，不相对引用引擎或其他已安装插件。先在源仓库运行 `npm run ui:install`，再将完整目录（含 `node_modules`）复制到 `~/.agent-autoloop/plugins/github-pr-notify/`。保留所有 `.ts` 文件，包括 `core.ts`、`main.ts`、`node-path.ts`。也可以链接已准备依赖的固定版本目录；更新后重启中台加载。Homebrew Node 通过稳定 opt 链接启动子进程，升级删除旧版本目录后仍能继续运行。无需修改内核。

新 PR 通知与 PR 查询复用同一个 A2UI PR 展示单元，包含完整标题、PR 链接、GitHub 作者头像与资料链接、状态、上海时区的创建和更新时间。查询只是摘要、分页与多个相同 PR 单元的组合。Issue 创建回执也共用基础组件和飞书适配器；共享展示源码在 [packages/a2ui](../../packages/a2ui)，[飞书适配器](../../platforms/feishu/README.md#三个场景共用一套展示)负责渲染与投递。旧排队事件缺少头像或更新时间时保留文字与未知时间，已关闭/合并的 PR 显示真实状态。

把下面的虚构配置存为 `/绝对路径/pr-notify.json`，权限 0600，父目录 0700。CLI 参数都是本人维护的数组，不使用 shell；可以用绝对程序路径，或 `["node", "/路径/cli.js"]`。

```json
{
  "enabled": true,
  "repositories": ["example/pet-app", "example/pet-backend"],
  "stateDir": "/绝对路径/pr-notify-state",
  "hubUrl": "http://127.0.0.1:3350",
  "sourceName": "github-pr",
  "sourceKey": "来源密钥",
  "ghCommand": ["/绝对路径/gh"],
  "larkCommand": ["/绝对路径/lark-cli"],
  "profile": "existing-bot",
  "chatId": "oc_example"
}
```

只连接本机 HTTP 中台，禁止重定向。默认按名单检查。接入已有仓库时只记录起点，后续新建的组织仓库从第一条 PR 开始检查。不要删除游标文件来重试，这会把故障期间尚未通知的 PR 当作历史。

给来源、PR 通道、本机通道各建一把对应密钥，分别放进私有配置：

```sh
agent-autoloop key new source github-pr
agent-autoloop key new channel pr-group
agent-autoloop key new channel local
```

将这些条目**合并**到现有 `rules.json`，保留已有规则与来源：

```json
{
  "sources": { "github-pr": { "name": "GitHub 新 PR" } },
  "agents": {
    "pr-poll": {
      "name": "检查新 PR", "worker": "my-mac", "use": "github-pr-notify",
      "command": ["poll", "/绝对路径/pr-notify.json"], "timeout": 3, "maxActive": 1
    },
    "pr-notice": {
      "name": "整理 PR 卡片", "worker": "my-mac", "use": "github-pr-notify",
      "command": ["notify", "/绝对路径/pr-notify.json"], "maxActive": 1
    }
  },
  "channels": { "local": { "name": "本机记录" }, "pr-group": { "name": "PR 群通知" } },
  "defaultChannels": ["local"],
  "rules": [
    {
      "name": "检查新 PR", "when": { "cron": "17 4 * * *" }, "to": "pr-poll",
      "cwd": "/已有工作目录", "group": "pr-notify", "parallel": 1, "maxActive": 1, "tell": "never", "prompt": "检查新 PR"
    },
    {
      "name": "GitHub 仓库事件检查", "when": { "source": "github-pr", "types": ["watch.ping", "watch.repository.*", "watch.pull_request.opened"] },
      "to": "pr-poll", "cwd": "/已有工作目录", "group": "pr-notify", "parallel": 1, "maxActive": 1, "tell": "never", "prompt": "检查新 PR"
    },
    {
      "name": "PR 群通知", "when": { "source": "github-pr", "types": ["pull_request.opened"] },
      "to": "pr-notice", "cwd": "/已有工作目录", "group": "pr-notify", "parallel": 1, "maxActive": 1, "prompt": "整理新 PR 通知",
      "channels": ["pr-group"]
    }
  ]
}
```

通知规则的 `parallel: 1` 让每个 PR 按 subject 独立排队，组内仍一次一轮；避免批量新增被合进超过回执上限的一轮。通知规则保留默认 `tell: needed`；`tell: never` 会抑制 FYI 卡片。

`defaultChannels` 不要指向 PR 群，避免将中台告警及其他规则的资料发进群。若已有合适的默认通道，保留它。没有默认通道时，复制官方 `examples/plugins/hello-channel/` 到安装目录的 `plugins/local-log/`，预建 0600 的本机日志文件。

`config.json` 对应合并：

```json
{
  "channels": {
    "local": { "use": "local-log", "key": "本机通道密钥", "file": "/绝对路径/private-cards.log" },
    "pr-group": { "use": "github-pr-notify", "key": "PR 通道密钥", "config": "/绝对路径/pr-notify.json" }
  }
}
```

运行 `agent-autoloop check`，空闲时 `agent-autoloop service install` 重启配置。建议 `worker.capacity` 至少 2，为长时间运行的 AI 与通知各留位置；原 AI 规则仍可设置 `maxActive: 1`。

## 查看、停用、卸载

```sh
agent-autoloop runs '检查新 PR'
agent-autoloop runs 'PR 群通知'
agent-autoloop why <轮次编号>
agent-autoloop pause '检查新 PR'
agent-autoloop resume '检查新 PR'
```

只暂停检查规则时，尚未投递的 PR 会在恢复后补发，因为来源游标未变。不要同时暂停通知规则后继续检查：中台对暂停规则不排队，恢复时需按提示 replay。要立即阻止发送，把私有配置 `enabled` 设为 false；已领取事件和卡片会报告失败，不会被当成已处理。恢复后中台在其重试预算内重派；超过预算的记录需人工从 `status`、`why` 核对并重新触发，不能保证长期停用后自动补发。长期停用宜先暂停检查规则、待通知队列清空再拔掉通道。移除两条规则、两个 Agent、来源及 PR 通道配置并重启，即可拔掉插件；本机默认通道及业务游标按需保留。

先完成[事件接入](../../services/github-watch/README.md)，再应用每日检查。示例在所配置时区的 04:17 补查。未配置 Webhook 的仓库只能等定时补查。

## 验证

先运行 `npm run ui:install`，再运行 `node --test tests/github-pr-notify.test.ts`。测试使用临时目录、临时中台、假 GitHub/飞书 CLI，覆盖游标、分页、丢失回执、携带依赖的独立安装、FYI、统一 PR 展示和群路由，不连接现有业务监听或发送真实群消息。真实安装的版本和读回证据另记在部署记录中。

## 自动接入一个组织

在私有通知配置添加可选的 catalog 对象。organization 为组织账号，id 为 GitHub 组织数字 ID，since 为开始接入的 UTC 时间，file 指向私聊助手 prRepositoriesFile 使用的绝对路径。文件必须事先存在且权限为 0600，内容是已授权仓库名数组。repositories 中组织外的仓库仍逐项指定。已配置组织的名单按 GitHub 完整分页更新，通知和查询共用同一份本机文件。给读取账号授予该组织所有目标仓库的读取权限。

每轮先批量查最新 PR 编号，只为有新编号的仓库分页读取明细。组织身份或分页不符时保留上次清单，按仓库重查。识别改名使用仓库编号。已存在仓库只建基线，之后新建的组织仓库从首条 PR 开始。保留每日补查。即时触发见[组织和个人仓库事件接入](../../services/github-watch/README.md)。
