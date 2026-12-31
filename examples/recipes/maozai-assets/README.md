# 猫在素材库

## 飞书群自助配置

在「猫在助手」专用群说「帮我配置素材库」。将卡片中的一句话交给本机 AI，由它读取 [Skill](https://maozai-assets-api.zhuyuxiang2xpi.workers.dev/SKILL.md) 并安装。把本机生成的「绑定素材库 …」整行发回原群，再让本机 AI 查询 Logo 验证。需要 Node.js 22 或更高版本和可以写入本人配置目录的 AI 工具。

确认信息包含时间和设备凭据的 SHA-256 摘要，15 分钟有效。只确认自己的设备。密钥留在本机，群成员无须获取共享 Key。查询、下载和新增范围仅限素材库。退群后下次成员同步会移除设备，每 15 分钟核对一次。同步服务中断超过 24 小时，设备访问会暂停到同步恢复。原有的独立 Key 仍须单独撤销。

## 使用已有的独立 Key

如需独立分发单个命令行文件，使用 [scripts/cli.mjs](skill/maozai-assets/scripts/cli.mjs)。仓库根的同名文件供已有代码兼容使用。命令返回 JSON，素材保留原始字节。

### 第一次使用

将收到的密钥文件保存在只有本人能读的目录。在 macOS 或 Linux 执行以下命令。在 Windows PowerShell 中用 `Get-Content .\\hokeem.key | node .\\cli.mjs login` 完成首次设置。也可用运行环境的密钥管理设置 `MAOZAI_ASSETS_KEY`。不要把密钥贴到聊天、命令行参数或仓库中。

```sh
node cli.mjs login < hokeem.key
node cli.mjs list
node cli.mjs search "小恐龙"
node cli.mjs get "Logo/小恐龙抱橘猫.png" "./logo.png"
node cli.mjs put "./封面.png" "内容案例/封面/新版封面.png"
```

`list` 支持目录前缀，`search` 按路径搜索，多个词以空格分开。下载不覆盖本地已有文件。上传支持 1 至 100,000,000 字节，只能新增。相同路径相同内容可重试，同名不同内容请换新路径。没有删除、覆盖或对外发布接口。原 GitHub 库是导入来源，新增素材只保存在私库。

## 接其他 AI

允许 AI 调用这份 CLI 即可。仅支持 HTTP 的工具可用 CLI 内的 HTTPS 地址，传 Authorization Bearer 凭据。GET v1/assets 支持 prefix 和 cursor，返回 items 与下一页 cursor。GET v1/asset?path= 返回原始文件。PUT 同一路径上传原始数据，需 Content-Length 与小写十六进制 x-content-sha256。路径用 UTF-8 URL 编码。下载时核对响应头中的 SHA-256。

## 运维

Worker 绑定独立私有 R2 桶。KEYS 通过 Worker secret 注入，内容是 SHA-256 摘要到调用者名称的 JSON 映射。撤销时移除对应摘要后重新发布密钥配置。服务端不保存原始 Key。新部署先单独配置访问域名和私有桶，再同步 CLI 内的固定入口。导入用 `node import.mjs <完整提交号> <本地裸仓库路径>`，只导入普通文件。它会核对 Git 对象和已存文件，不执行素材中的代码。

### 群绑定服务

部署 `wrangler.toml` 前单独建立 ACCESS 私有桶。静态文件只发布 Skill 目录内的说明、脚本、界面描述和编译好的分享页程序及样式。接收端单独生成前缀为 mb_ 的 32 随机字节 base64url 凭据，保存为本机私有文件。Worker 的 BINDER_HASH 只存完整凭据的 SHA-256 十六进制摘要。该凭据只能向 PUT /v1/devices 同步设备清单，不可读取素材。设备凭据不能同步清单。

在企业飞书接收端的私有配置中设置 `assetSetup.chatId` 为唯一授权群，`assetSetup.keyFile` 为上述文件的绝对路径。使用现有群成员读取及回复权限。接收端按事件发送者的 open_id 核验成员，绑定表保存在该群接收端的 relay.sqlite 内。每个私库只配置一个绑定服务。服务端部署同时带上 plugins/feishu-replies 及其依赖，通过原有 A2UI 渲染卡片。可在问答规则中加入本页首段的安装说明，供自由提问使用。模型不参与签发授权。

### 助手临时分享

只有已配置的 bot 身份可向 `POST /v1/shares` 提交路径清单，最多 5000 项。服务在独立 ACCESS 桶内按随机令牌的摘要保存快照，授权自签发起 24 小时有效。持有链接者可以浏览本次清单和下载对应原件，不能追加路径、写入、查看后续新增文件或获取素材库密钥。不要将链接发往目标会话以外。单个下载链接仍返回原件。

### Kumo 分享页

按[助手前端](../../../web/README.md)安装工作区依赖。在本目录执行 `npm test`，用 `npm run deploy` 构建并发布。不要把素材、令牌、配置文件或本地截图放到静态目录。原有的分享链接可以直接使用新版页面。前端从本次分享的下载清单读取文件名、大小和原有编号，禁用脚本仍可下载。搜索、切换视图和全选只作用于当前筛选结果，已选项可以跨文件夹保留。

- 预览使用 `?preview=1`，支持单段字节范围。仅允许浏览器可显示的图片和视频，其他格式下载查看。浏览器不支持视频编码时可下载原件。
- 列表图片用 `?preview=thumb`。对大于 60,000 字节的图片，可将经原件 SHA-256 核验的 WebP 缩略图存入私有 ACCESS 桶的 `previews/v1/<sha256>.webp`，建议长宽不超过 600 × 640。缩略图缓存独立于分享，不会延长授权。未缓存的图片使用原图。缓存不加入素材清单。
- 多选时由浏览器按原目录打包 ZIP，服务端不留压缩包。支持文件保存选择器的浏览器对超过 100 MB 的任务直接写盘，其余浏览器在本地组装后下载。打包过程中可以取消。
