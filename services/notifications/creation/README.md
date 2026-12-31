# 宠物创建私聊通知

目标是让每次新建宠物对应一张私聊卡片。云端完成、失败、取消或恢复都更新该卡片。排除测试账号、已有宠物同步，缺失信息标未上报。只向部署时绑定的应用和用户发送，禁止转发。不要改动企微任务、投递回执或发布现有 API。

后端迁移与通知服务一同发布。会话新增和状态变化在原事务中写入独立队列，通过 PostgreSQL NOTIFY 发空信号。提交后唤醒通知进程，回滚没有事件。新建流程稍后关联也会唤醒。队列只存键、版本、幂等信息和回执。终态在服务停机期间到达时直接发送最新状态。过期重试不能生成第二张卡片。

验收需验证事务回滚、离线补发、并发状态变化、收件人隔离和原卡更新。先在隔离环境检验，生产先启用队列。旧定时任务停妥、交接成功后才启动新发送进程。

## 安装与停用

从干净的仓库归档根目录以本目录的 Dockerfile 构建。服务只需到 PostgreSQL 和飞书的出站连接，不开放端口。以 65532 身份只读挂载 /run/creation.json，文件权限 0400。database 只给 host、database 和独立密码。recipient 只给 platform、grants（仅 send）、appId、appSecret、directUser、directChat、chatIds（空数组）、allowedConversations（仅包含 directUser 的 SHA-256 小写十六进制）。pin 独立核对应用和用户后取 appId、一个 NUL 字节和 directUser 的 SHA-256 小写十六进制。directChat 必须是这两个身份之间验证过的私聊。

1. PostgreSQL 17 空白隔离实例建立 creation_fixture，依次用 psql -X -v ON_ERROR_STOP=1 -v binding=指定摘要 执行 test/fixture.sql 和 install.sql。本地集成测试的摘要为 64 个 a。设置专用登录密码，在该库以管理员身份运行 node test/integration.mjs，测试进程通过 PG 环境变量连接，两个测试用户需共用测试密码。不要对生产运行测试脚本。
2. 生产只执行一次 install.sql，传入核对过的 pin 作为 binding，给专用角色 petwins_creation_delivery 设置独立强密码。安装有短锁超时，任一步失败整体回滚。服务角色只能读取待发视图和绑定，更新投递状态。禁止在生产插入测试会话。默认不回填。由 Mac 迁移时，此时不要启动生产发送。等待旧进程空闲并暂停调度，保留其状态文件。以只读方式从 watch 读取 pin 和 started，从 cards 取 key、ref、status 全部回执，生成 JSON 对象 {pin, started, cards: [...]}，通过私有输入传给 psql 的 snapshot 变量执行 handoff.sql。任何丢失或待核实的回执都会阻止交接。确认交接成功再启用新进程。切换期间提交的事件保留在队列中。
3. 使用自动重启策略启动一个容器，核对 creation_listener_ready、数据库监听连接和队列。确认交接无误后清理旧调度文件。没有定时扫描。数据库断线后重启先监听再补读，发送失败 30 秒后重试。首次 POST 结果不确定时复用同一 UUID，超过 50 分钟标记 held，需人工核实回执，禁止直接重新发送。
4. 暂停时停容器，保留触发器和队列。回退使用相同绑定和队列的上一镜像。要彻底停用，先核对全部未结回执，再在短锁事务中删除此次安装的四个 creation_push_* 触发器。保留专用模式和回执，避免重复投递。

## 创建详情和首次拖拽

在 install.sql 之后执行一次 details.sql，已有实例只需执行后者。用新容器接替旧容器，共用原队列和私聊绑定。仅授予投递账号待处理视图的读取权限。details 视图由数据库管理员按单一会话核验或回放，不能授权给投递账号。注册日期按北京时间与创建日比较，首次创建按此前是否有实际创建会话判断。同一账号最近一次登录记录用“最近登录”标识。注册用码依赖运营统计已有的 petwins_invitation_reports.registration 视图，缺少证据时不推定注册归因。后台按钮需要正常登录。

图片选择本次会话和用户的上传主图或最早的参考图。仅私聊 recipient 配置 grants 为 send 和 media 时启用。将宿主 /run/petwins-reference 以只读挂载到同路径，使用本目录的 systemd 套接字和模板服务。宿主将 reference.py 和只读的 COS SDK 库安装到 /opt/petwins/runtime/creation-reference 及其 lib 目录，通过 systemd 加密凭证 reference-cos 注入 id 和 secret。宿主只读取匹配固定路径、内容摘要和大小的 JPEG，卡片不携带存储地址。缺图时保留文字卡片。新建使用的数据库角色须具备 public 模式的 USAGE 权限。

每次创建只发一张卡片。创建中每张卡的进度和参考图变更合并到最新一次，距离上次发布至少 10 秒再刷新。状态变化和首次拖拽立即更新，不等待进度计时。服务重启会重置这段等待时间，仍沿用原消息。已知其他账号的事件不计入。后续拖拽不单独唤醒，次数为卡片更新时的快照。超出飞书更新期限的会话不因拖拽再次唤醒。
