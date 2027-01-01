# 正式业务服务

| 服务 | 入口 | 运行边界 |
| --- | --- | --- |
| [反馈服务 · 飞书](feedback/README.md) | receiver.mjs、ai/main.mjs、ai/bug-worker.mjs | 企业群、私聊、运营、Bug 的授权和状态分别配置 |
| [反馈服务 · Slack](../platforms/slack/README.md) | feedback/socket.mjs | 固定工作区和频道，沿用独立的状态目录与回执 |
| [通知](../platforms/README.md) | notifications/index.mjs | 按后端投递记录逐条发出，企微待切换 |
| [GitHub 组织和个人仓库事件](github-watch/README.md) | edge.mjs、connector.mjs | 验签后暂存最少信息，交给本机中台并唤醒 PR 检查 |
| [运营](maozai-ops/README.md) | edge.mjs、service.mjs | 原域名、飞书登录、原会话权限和实时查询 |
| [素材](maozai-assets/README.md) | worker.mjs、cli.mjs | 私库、设备授权、限时分享和下载 |

从仓库根目录执行 `npm run lint`、`npm run feedback:install`、`npm run test:feedback`。运营服务另执行 `npm --prefix services/maozai-ops ci`。分别运行两个 Worker 目录的 `npm test`。前端共用 [web](../web/README.md) 的构建与发布入口。

服务目录以部署单元命名。每个服务使用私有 package.json、package-lock.json 和 test 脚本。安装与部署文件留在服务目录。业务代码、运行配置和构建脚本禁止从 examples/recipes 加载实现。示例、测试和历史说明允许引用示例。检查脚本按目录和文件类型识别新服务，无需逐个登记名称。

发布从同一提交准备服务、插件和网页，配置与状态保留在代码树外。切换时先检查待处理队列，停止旧实例后再使用原状态目录启动新实例。不要让同一个群的两个接收器同时运行。回退时恢复上一版启动路径和程序，保留消息、授权与回执。
