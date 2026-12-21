# Ubuntu 用户级空实例

## 实例边界

本方案用于 Ubuntu 24.04 x86_64，在非 root 用户的 `~/merowl-prod` 下独立运行。只监听服务器回环。Web 为 18080，API 为 18081，PostgreSQL 为 15488，Redis 为 16388。不要把这些端口加入安全组。首装仍是未创建管理员的空实例；GitHub App、模型端点和试点数据迁移均按下方可选步骤单独配置。

通过 SSH 本地转发打开 `http://127.0.0.1:18080/`，保留该地址以匹配来源检查。已有 Webhook 隧道的客户端应使用独立 SSH 配置，避免重绑 RemoteForward。

```sh
ssh -F none -N -T -o ExitOnForwardFailure=yes -L 127.0.0.1:18080:127.0.0.1:18080 -p PORT -i KEY USER@SERVER
```

初始化凭据保存在服务器 `~/merowl-prod/data/setup-token`，仅供部署者在可信终端使用。不要发送到聊天、日志或仓库。若计划迁移已有账号，保留空实例，先设计切换与回退，再决定是否初始化。

## 工具与首装

系统提供 Bash、curl、OpenSSL、Git、flock、systemd 用户总线。确认 `loginctl show-user "$USER" -p Linger` 返回 yes。当前用户需有权使用用户服务。准备私有目录，复用系统已有的兼容 libpq 等依赖。软件包来自 Ubuntu 签名软件源，运行时维护者需跟进安全更新。以下示例用于全新目录。

```bash
set -eu
umask 077
mkdir "$HOME/merowl-prod"
cd "$HOME/merowl-prod"
mkdir cache runtime releases data
cd cache
apt-get download postgresql-16 postgresql-client-16 redis-server redis-tools libjemalloc2 liblzf1 nginx
for deb in *.deb; do dpkg-deb -x "$deb" ../runtime; done
node_file=node-v22.24.0-linux-x64.tar.xz
curl -fsS "https://nodejs.org/dist/v22.24.0/$node_file" -o "$node_file"
echo "d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2  $node_file" | sha256sum -c -
tar -xJf "$node_file" -C ../runtime
cd ../runtime
ln -s node-v22.24.0-linux-x64 node
export PATH="$PWD/node/bin:$PATH"
npm install --prefix "$PWD/tool" --ignore-scripts --no-audit --no-fund pnpm@10.28.2
```

用 `git archive` 从已审查的提交生成归档，经 SCP 送到 cache，校验 SHA-256，解包到 `releases/<40位提交号>`。不要复制开发目录、凭据或 node_modules。运行以下命令，REV 为该提交号。

```bash
cd ~/merowl-prod
bash "releases/$REV/deploy/install-user.sh" "$REV"
systemctl --user is-active merowl@{postgres,redis,api,worker,web} merowl-watch.timer
curl -fsS http://127.0.0.1:18080/api/v1/setup/status
bash current/deploy/service.sh probe
```

## 可选配置：模型与 GitHub App

`service.sh` 只从实例 `data/` 目录读取这些配置，不继承调用环境里的同名变量。文件缺失时保持空实例默认：仅本机回环模型端点、远程关闭、GitHub 禁用、自动分析与平台写入关闭。

- **模型端点**：复制 `current/deploy/ai.env.example` 为 `data/ai.env`（权限 600），填写 `MEROWL_AI_ENDPOINTS`（逗号分隔的完整 `/v1` 地址）和 `MEROWL_AI_ALLOW_REMOTE`（0/1）。API 与 Worker 启动时同时读取；模型密钥不写入此文件，仍在「模型与用量」中登记并由 `data/ai-key` 加密。开启远程 HTTPS 端点前确认材料外发授权。
- **GitHub App**：创建 `data/github/`（权限 700），复制 `current/deploy/github.env.example` 为 `data/github/app.env`（600）并替换占位值，在同目录放置 600 权限的 `client-secret`、`webhook-secret`、`private-key.pem`。`MEROWL_GITHUB_WEBHOOK_SECRET_FILE` 等路径由 `service.sh` 设置；`MEROWL_GITHUB_ALLOW_ISSUE_WRITES` 固定为 0；`MEROWL_GITHUB_AUTO_ANALYZE` 默认 0，仅在本地模型预算和机器人规则就绪后显式设为 1。配置不完整或密钥文件权限不符时服务拒绝启动。
- **Webhook 直收**：配置完成后使用 [deploy/webhook-bt-direct.conf](../deploy/webhook-bt-direct.conf) 让公网 HTTPS 入口直接代理到回环 API 18081，见 [Webhook 说明](webhook-bt.md)。旧 SSH 隧道只用于本机隔离试点，不能与直收同时接收事件。
- **迁移已有试点**：参见[本地试点迁移与回滚方案](pilot-migration.md)。先冻结本地、预检恢复，再切换数据库与回调；目标数据库与 `merowl_before_*` 旧库在验收前都要保留。

## 恢复与回滚

- 五个用户服务退出后由 systemd 重启。每两分钟检查一次本地 API 与 Web，连续两次探测失败尝试重启对应进程。服务持续失败会触发频率限制，修正根因后运行 `systemctl --user reset-failed` 时只指定受影响的单元。主动停止的服务不会被定时器强制拉起。
- 队列使用 Redis AOF。探针只写测试回执，不创建业务数据。数据库备份使用 `bash current/deploy/service.sh backup`，生成私有 dump 并检查目录可读性。该动作不备份 AI 主密钥、配置、Redis 或外部文件。接入业务数据前另行安排加密异机备份和恢复演练。
- 恢复已有备份使用 `bash current/deploy/restore-user.sh <dump>` 先恢复到独立暂存库并核对迁移记录与行数；加 `--apply` 才切换，`--rollback` 切回 `merowl_before_*`。步骤、冻结条件与跨 PostgreSQL 主版本限制见[迁移方案](pilot-migration.md)。
- 更新前排空任务并备份。安装器会保留旧目录和 data/previous 指针。若发布失败，先确认旧版是已验收的可用版本。数据库兼容时停止应用服务，将 current 切回已验收版本，恢复对应用户单元，执行 daemon-reload 后启动并检查页面、队列。不要盲目切回首次失败的目录。若数据库不兼容，先在独立实例恢复匹配备份、核对迁移与任务，再切换。不要清空当前数据库或重放结果未知的写请求。
- 公开服务需另行审核 HTTPS、来源策略、密钥、源代码获取入口与数据切流。当前配置仅用于隔离回环验收；公网仅按直收片段开放签名 Webhook 精确路径。
