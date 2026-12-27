# 猫在素材库

给使用 Node.js 22 或更高版本的 AI 或同事一份 `cli.mjs`，通过私密渠道另给单独的素材 Key。不需要 GitHub、飞书或 Cloudflare 登录。命令返回 JSON，供 AI 调用。所有文件都保留原始字节。

## 第一次使用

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
