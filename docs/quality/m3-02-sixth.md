# M3-02 第六批 · 服务器直收、迁移与复核模型准备

本批次补齐解除本地电脑依赖所需的配置、迁移脚本与评估入口，并放宽独立复核模型的费率/凭证范围。以下区分已本地验证与仍需目标环境验收的内容。设计取舍见 [ADR 0026](../decisions/0026-m3-02-server-migration.md)。

## 已交付

- **Webhook 直收**：新增 [deploy/webhook-bt-direct.conf](../../deploy/webhook-bt-direct.conf)，公网 HTTPS 仅允许 `POST /api/v1/github/webhook`，限制 256 KiB，只转发 Content-Type 与三个 GitHub 投递头到回环 API 18081。旧隧道片段与 Windows 本地试点步骤保留为回退方案，文档明确两者不可同时接收。
- **实例配置**：[deploy/service.sh](../../deploy/service.sh) 从 `data/ai.env` 读取模型端点与远程开关，从 `data/github/app.env` 与三个 600 权限密钥文件读取 GitHub App 配置；启动前清除调用环境中的同名变量，平台写入固定关闭，自动排查默认关闭，发现配置或权限不符即失败退出。提供 `deploy/ai.env.example` 与 `deploy/github.env.example`。
- **试点迁移与回滚**：新增 [deploy/restore-user.sh](../../deploy/restore-user.sh) 与[迁移方案](../pilot-migration.md)。脚本先在独立暂存库恢复并执行目标版本迁移，核对迁移记录、关键表行数和未完成任务；`--apply` 仅在没有连接时备份并交换数据库，`--rollback` 切回旧库。方案说明冻结、临时导出、AI 主密钥、GitHub/模型配置、本地挂载、跨 PostgreSQL 主版本限制与验收清单。
- **独立复核模型**：Issue 复核路由不再限定本地零费率无凭证模型，改为要求与主分析模型登记不同且路由、模型/凭证、机器人和授权有效；复核按自身单价、凭证和预算报价计费，兼容旧零费率上下文。自动事件排查仍只允许回环端点；远程复核需要显式开启远程端点与机器人远程权限并人工确认。界面与文档同步更新。
- **真实 Issue 数据集入口**：[tools/evaluate-issues.mjs](../../tools/evaluate-issues.mjs) 加载 `schema: 1` 数据集，默认读取 [公开试点样本](../../tools/fixtures/issue-eval/pilot.json)（`merowl-dev/merowl` #2 与 #1），可用 `--cases` 或 `MEROWL_EVAL_CASES` 追加样本；支持规则分类预期与源码唯一标记的分支/行号事实检查，`--live` 仍只向指定回环模型发送合成内容。

## 已执行的本地验证

| 项目 | 结果 |
| --- | --- |
| `pnpm check` | 通过。5 个共享包与 3 个应用类型检查，28 个测试文件 63 项通过（新增复核费率回退测试），确定性评估 58 项通过（合成 55 + 真实 Issue 3），生产构建与构建输入/17 份许可/页面隔离检查通过 |
| `pnpm check:source` | 通过。3 项扫描工具测试通过，工作区 359 个路径 0 项待复核 |
| `bash -n deploy/*.sh` | 通过 |
| 静态构建检查 | 检查直收片段的路径/方法/HTTPS/大小/转发头与回环目标，脚本的禁写与恢复关键参数 |

## 未执行与待验收

- 集成测试 `tests/integration/issue-center.cjs` 已补充“带凭证计费复核模型通过预览、停用凭证后拒绝”用例。2026-12-22 在本地 Docker 临时 `postgres:17-alpine` 空库执行 `pnpm test:integration` 通过（8/8）；未配置 `REDIS_HOST` 时无需 Redis。复核价格字段为 `numeric(14,4)` 字符串，测试改用数值断言。
- 未连接目标服务器，未执行真实直收切换、Nginx 重载、暂存恢复、`--apply` 切换或 `--rollback`。恢复脚本只通过语法与静态检查，需按迁移方案在目标实例演练并记录。
- 未调用任何外部模型或远程端点；当前仍只有本地离线模型试点记录。主分析与独立复核的真实双模型对照需要在获得端点与授权后执行。
- 真实 Issue 样本目前只有公开试点仓库的两条工单，未达到测试规范要求的 10 组经许可历史 Issue 与修复 PR；`--live` 未对真实样本执行，避免改变“只发送合成内容”的承诺。
- 平台评论和标签写入继续关闭；发布前停止、部分成功、结果未知和人工确认仅保留既有替身验证，未开展真实写入演练。
