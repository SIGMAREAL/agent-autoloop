# Slack 原生回复通道

只发送原生 notice 回执，接收在 [Slack 场景](../../examples/recipes/slack-feedback/README.md)。配置 `use: slack-replies` 和私有 AI 配置路径；规则只把自己的卡片路由到本通道，保留已有 defaultChannels。

使用共享官方 A2UI Core 校验协议、绑定、按钮与头像来源，自行映射到 Slack Block Kit。普通答案也包装为 A2UI Text；Markdown 表格转换成原生 table，普通文字保留 plain_text，不执行提及。只发送到私有配置里的一个频道；AI 无法指定收件地址。

同一回执分段发送并持久保存 Slack 收据，Hub 确认失败时复用原消息。若发送结果未知，先通过原 metadata 标记查回；找不到时保持未知，不盲目新发。后续版本通过 chat.update 更新同一消息。GitHub 建单回执也复用这个传输。

复制完整插件及安装后的固定依赖到插件目录，不启动第二个事件监听。`npm run feedback:install` 会准备相关依赖；测试在 Slack 场景的 test 目录，覆盖范围、去重、原附件、A2UI 表格、公开 Issue 隐私和丢失回执。
