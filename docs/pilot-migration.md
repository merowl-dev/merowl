# 本地试点数据迁移与回滚方案

把本机试点已有数据库、AI 主密钥和必要配置迁移到 [Ubuntu 用户级实例](deploy-user.md) 的 `~/merowl-prod`，并在切换前后保留可核对的恢复点。本文是待执行的运维方案，不代表已完成真实迁移。实际切流、域名与 GitHub 回调切换仍需维护者单独确认。

## 1. 前提与数据清单

- 目标实例先按[部署指南](deploy-user.md)安装同一提交的发布目录，保持空实例或已备份的旧库；不要先把旧实例投入生产。升级目标版本前核对 `current` 指向的提交和迁移编号。
- **PostgreSQL 主版本必须一致。** 当前用户级部署解包的是 PostgreSQL 16。若本地试点来自 Compose 的 PostgreSQL 17 或其它主版本，不要直接恢复高版本 dump；先在源库或目标库统一主版本并重新导出，再继续本文步骤。跨主版本恢复不在本方案支持范围。
- 源与目标使用同一份 `MEROWL_AI_KEY_FILE` 才能解开库中的 `ai_credentials`。只在本地存在已登记凭证时迁移主密钥；若本地 `ai_credentials` 为空，可保留目标实例自己的随机主密钥。
- 不迁移 Redis 队列、AOF、浏览器会话、运行中的本地模型进程或本地只读挂载目录。迁移前停止写入并排空队列，恢复后由目标 Worker 按数据库状态重新处理待办。
- 本地 `MEROWL_MOUNTS` 仓库在目标实例没有对应只读挂载，不能直接访问；后续改用 GitHub 来源重新接入并获得授权，不要为了恢复访问把开发目录复制到服务器。

| 对象 | 位置示例 | 处理方式 |
| --- | --- | --- |
| PostgreSQL 数据库 | Compose 卷 `pgdata` 或独立 `merowl` 库 | `pg_dump -Fc` 导出，目标暂存库恢复并迁移后切换 |
| AI 主密钥 | 本地 `.secrets/ai-key` | 有已加密凭证时复制到 `~/merowl-prod/data/ai-key`，保留原文件校验值 |
| 初始化凭据 | `.secrets/setup-token` | 已有账号的库不需要覆盖目标 `data/setup-token`；初始化状态在数据库内 |
| GitHub App 配置 | GitHub App 设置页 | 按[直收说明](webhook-bt.md)写入 `data/github/app.env` 与三个 600 权限密钥文件 |
| 模型端点配置 | 环境变量或 `data/ai.env` | 按目标服务器上实际可用的模型与授权设置，不照搬本机回环地址 |
| Redis / 本地挂载 | 本地卷与目录 | 不迁移；停止旧实例后保持原样用于回退 |

## 2. 冻结本地试点

1. 在本地设置 `MEROWL_GITHUB_AUTO_ANALYZE=0`，停用或关闭 GitHub 写入开关，停止 `node tools/webhook-gate.mjs` 和 SSH 反向隧道，避免继续接收事件。
2. 等待排队与在途调用结束。只读检查，不盲目重试结果未知的调用：

```sql
SELECT status, count(*) FROM code_questions GROUP BY status ORDER BY status;
SELECT status, count(*) FROM ai_attempts GROUP BY status ORDER BY status;
SELECT count(*) FROM ai_credentials;
SELECT count(*) FROM initialization;
```

`queued`、`sending`、`reserved` 应清零后再导出；`unknown` 调用先按[模型指南](model-policy.md)人工核对，未能处理时记录编号并接受迁移后仍需核查。之后停止本地 API、Worker、Web 和数据库写入，保留本地数据库目录或 Compose 卷不动，作为回退备份。

## 3. 导出与传输

确认源库版本并导出自定义格式备份，不使用 `--create`：

```sh
# 本地 PostgreSQL：先按 docs/development.md 设置 PGHOST/PGPORT/PGUSER/PGDATABASE/PGPASSWORD
psql -XAtc 'SHOW server_version'
pg_dump -Fc -d merowl -f pilot-$(date -u +%Y%m%dT%H%M%SZ).dump

# 或 Compose（db 用户为 merowl）：在容器内写文件再复制，避免 Windows PowerShell 重定向破坏二进制
docker compose exec db pg_dump -U merowl -d merowl -Fc -f /tmp/pilot.dump
docker compose cp db:/tmp/pilot.dump ./pilot.dump
docker compose exec db rm /tmp/pilot.dump
```

导出后立即校验 `pg_restore -l pilot.dump >/dev/null` 并计算 SHA-256（Windows 可用 `Get-FileHash`）。把 dump 经 SCP 放到服务器私有目录，例如 `~/merowl-prod/incoming/`，目录权限保持 700，dump 文件权限 600。不要通过聊天、邮件或仓库传输。

需要迁移 AI 主密钥时，用同样方式复制到服务器临时位置并比较 SHA-256；在切换前备份目标原密钥并原子替换：

```bash
cd ~/merowl-prod
mkdir -p incoming && chmod 700 incoming
cp -p data/ai-key data/ai-key.before-migration
install -m 600 incoming/ai-key data/ai-key
sha256sum data/ai-key incoming/ai-key
```

## 4. 目标实例准备

1. 按[部署指南](deploy-user.md)和 [GitHub App 配置](webhook-bt.md)准备 `data/github/`（目录 700、文件 600）与可选 `data/ai.env`。`data/github/app.env` 中的 `workspaceId` 必须与数据库中待分析空间一致；`MEROWL_GITHUB_AUTO_ANALYZE` 先保持 0，`MEROWL_GITHUB_ALLOW_ISSUE_WRITES` 由 `service.sh` 固定为 0。
2. 若目标服务器使用不同于本机的模型端点或远程端点，先在 `data/ai.env` 配置并让 API 与 Worker 同时加载；远程 HTTPS 需要明确的外发授权后设置 `MEROWL_AI_ALLOW_REMOTE=1`。库内已有模型的 endpoint 若在新环境不可用，切换后在界面停用或改绑新模型和凭证，不要伪造同地址服务。
3. 确认目标 `PostgreSQL`、`Redis` 服务在运行且只监听回环：

```bash
systemctl --user is-active merowl@{postgres,redis}
ss -H -lnt
```

## 5. 预检恢复（不切换）

在服务器上先运行不切换的验证模式。脚本会新建独立暂存库 `merowl_restore_<UTC>`，以 `merowl_app` 为属主恢复、执行当前发布迁移、核对迁移记录和关键表行数，最后删除暂存库；现有 `merowl` 不受影响：

```bash
cd ~/merowl-prod
bash current/deploy/restore-user.sh ~/merowl-prod/incoming/pilot.dump
```

检查输出中的迁移记录（应与发布目录 `packages/storage/migrations/meta/_journal.json` 条数一致）、各表行数以及未完成任务警告，并与本地导出前查询结果对照。出现版本错误、迁移记录不一致或行数异常时停止，不要进入切换。

## 6. 切换

确认旧库与当前目录已备份后，追加 `--apply`：

```bash
bash current/deploy/restore-user.sh ~/merowl-prod/incoming/pilot.dump --apply
```

脚本执行以下动作：停止 `merowl@web`、`merowl@worker`、`merowl@api`；确认没有到 `merowl` 的连接；把当前库另存为 `backups/pre-restore-<UTC>.dump`；把原库重命名为 `merowl_before_<UTC>`，把验证过的暂存库改名为 `merowl`；写入 `data/pilot-restore` 记录；启动服务并检查 `setup/status`、页面与队列探针。脚本不切换 `current` 发布目录；需要同时升级代码时先按[部署指南](deploy-user.md)完成发布与迁移，再执行本方案。

随后完成回调与验收：

1. 先确认本地入口和隧道已停止。把宝塔站点配置文件中的旧隧道片段替换为 [deploy/webhook-bt-direct.conf](../deploy/webhook-bt-direct.conf)，保存前测试 Nginx 配置，再重载。GitHub App 的 Payload URL 保持不变，仍为 `https://<子域名>/api/v1/github/webhook`。
2. 在 GitHub App 的 Recent Deliveries 中使用已有 ping 事件 Redeliver，预期 204；不要发送未签名测试密钥。确认本地没有收到任何投递，服务器 API 正常。
3. 通过 SSH 本地转发或已审核入口登录，检查 `setup/status` 为已初始化、原账号可登录（Cookie 按主机绑定，通常需重新登录）、仓库与快照、Issue 与审批历史、知识记录、模型/凭证可用性和预算占用。模型与端点不一致时先修复再试调用。
4. 核对 `/api/v1/repos/...` 相关页面的写入标记仍为关闭，默认观察；需要自动事件排查时再显式开启 `MEROWL_GITHUB_AUTO_ANALYZE=1`。不要把本地挂载路径加入服务器的 `MEROWL_MOUNTS`。

## 7. 回滚

- **切换前**：预检模式或 `--apply` 在改名之前失败时只清理暂存库，现有实例不变。服务若被停止，用 `systemctl --user start merowl@api merowl@worker merowl@web` 恢复并检查。
- **已切换但未验收通过**：停止服务器应用写入后执行

```bash
cd ~/merowl-prod
bash current/deploy/restore-user.sh --rollback
```

脚本把当前库改名为 `merowl_failed_<UTC>`，把 `merowl_before_<UTC>` 切回 `merowl`，启动服务并检查就绪。随后按记录把 `data/ai-key.before-migration` 恢复为 `data/ai-key`（如已替换），按需要恢复旧 GitHub/AI 配置与宝塔旧片段；确认本地试点仍处于冻结状态后，再决定是否重新启动它。不要同时让服务器与本地实例接收同一个 GitHub App 的投递。
- **切换后较晚发现数据问题**：不要直接清空当前库或重放结果未知的写请求。先停止应用，停止新事件，核对 `backups/pre-restore-<UTC>.dump` 与 `merowl_before_<UTC>`，用 `restore-user.sh` 预检恢复，再安排独立窗口回切。
- 验收通过并保留一份异机加密备份后，再由维护者决定清理 `merowl_before_*`、`merowl_failed_*` 与 `incoming` 中的 dump。回滚前始终保留本地试点目录或卷。

[部署指南](deploy-user.md) · [Webhook 接收](webhook-bt.md) · [模型策略](model-policy.md) · [数据库说明](database/README.md)
