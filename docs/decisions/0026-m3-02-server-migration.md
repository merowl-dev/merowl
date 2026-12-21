# 0026 · 服务器直收、试点迁移与独立复核模型

## 背景

alpha.2 试点仍靠本机 SSH 反向隧道接收 GitHub Webhook；用户级实例尚未接入 GitHub、模型端点或已有试点数据。独立复核只允许无凭证、零费率的回环模型，无法接入更强的主分析或复核服务。评估脚本只有合成样例和硬编码的 #2 代码检查，缺少可追加真实 Issue 的数据集入口。上述能力需要在不放开默认禁写、不隐式外发材料的前提下补齐，降低对本地电脑持续在线的依赖。

## 决策

- **服务器直收 Webhook**：新增公网 Nginx 片段 `deploy/webhook-bt-direct.conf`，只允许 HTTPS POST 精确路径 `/api/v1/github/webhook`，限制 256 KiB 并只转发 Content-Type 与三个 GitHub 投递头，直接代理到回环 API 18081。独立实例由 `data/github/app.env`（600）和同目录 600 权限的 `client-secret`、`webhook-secret`、`private-key.pem` 提供 GitHub App 配置，`service.sh` 只从实例 `data/` 读取并校验权限与格式。平台写入开关固定为 0，自动分析默认关闭，需要时显式设为 1。旧 18321 隧道片段保留给本地隔离试点，两种接收方式不可同时启用。
- **实例配置**：`service.sh` 新增可选 `data/ai.env`（600），只用于 `MEROWL_AI_ENDPOINTS` 与 `MEROWL_AI_ALLOW_REMOTE`；启动前清理调用环境中的同名敏感变量，保证 API 与 Worker 读取同一实例配置。缺失文件维持空实例默认（仅回环端点、远程关闭）。
- **试点迁移与回滚**：新增 `deploy/restore-user.sh` 与[迁移方案](../pilot-migration.md)。脚本先把 `pg_dump -Fc` 恢复到独立暂存库，以 `merowl_app` 为属主、执行目标发布迁移并核对迁移记录、关键表行数与未完成任务，默认清理暂存库；`--apply` 停止应用、确认无连接、备份当前库并交换库名；`--rollback` 把 `merowl_before_*` 切回并保留失败库。跨 PostgreSQL 主版本不自动转换；AI 主密钥、GitHub/模型配置、Redis 与本地挂载按文档单独处理，不随脚本自动覆盖。
- **独立复核模型**：`issue_review` 路由不再限定回环、零费率、无凭证，只要求与主分析模型登记不同，且路由、模型/凭证启用、机器人与授权在当前版本下有效。复核上下文记录复核模型单价，报价与扣费使用该模型自身价格、凭证和预算；旧记录缺少单价时按零费率兼容。确认与领取仍复核路由版本、主模型、机器人、凭证版本和端点白名单。自动事件排查仍只允许回环端点；远程复核需要显式开启远程端点与机器人远程权限并人工确认。
- **真实 Issue 评估集入口**：`tools/evaluate-issues.mjs` 加载带 `schema: 1` 的数据集文件，默认包含公开试点仓库 `merowl-dev/merowl` 的 #2 与 #1，覆盖规则分类和源码标记事实检查；可用 `--cases` 或 `MEROWL_EVAL_CASES` 追加经许可的真实样本（可内嵌摘录与起始行）。`--live` 仍只向显式指定的回环模型发送合成内容；真实样本的实时模型评估需单独授权执行。

## 代价与边界

- 远程复核会把材料发送到外部模型端点，必须先配置 HTTPS 端点、显式允许远程并核对机器人权限；自动模式不适用，预算和人工审批仍然有效。
- 迁移脚本只处理 PostgreSQL，且要求源与目标主版本一致；真实切换需要单独窗口、冻结本地写入并切换公网回调。本批次未连接服务器执行切流。
- 数据集目前只有两条公开试点工单，未达到[测试规范](../quality/README.md)要求的 10 组经许可历史 Issue/PR；模型实调结果、真实双模型对照和服务器恢复演练仍需维护者验收。
- 新增配置文件和脚本不改变数据库结构；回退时保持 `MEROWL_GITHUB_ALLOW_ISSUE_WRITES=0`，使用 `--rollback` 切回旧库并恢复原 `data/ai-key` 与旧 Nginx 片段。

## 验证方法

- 类型检查、单元测试（含复核费率回退测试）、58 项确定性评估、构建与源码扫描由 `pnpm check` / `pnpm check:source` 执行。
- 集成脚本补充了带凭证计费复核模型与停用凭证拒绝用例；需要在隔离 PostgreSQL/Redis 环境执行。
- `deploy/restore-user.sh` 与 `deploy/webhook-bt-direct.conf` 已做 `bash -n` 和构建期静态检查；真实服务器直收、暂存恢复、切换与回滚需按迁移方案在目标实例演练后记录。
