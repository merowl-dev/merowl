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

## 目标服务器实测（2026-12-22）

在用户级部署实例（Ubuntu、PostgreSQL 16，用户 `merowl`，`~/merowl-prod`，回环端口 18080/18081/15488/16388）执行：

| 项目 | 结果 |
| --- | --- |
| 升级与初始化 | 从 `4f8f813` 升级到 `90a3cd9`（`deploy/install-user.sh`），无新增数据库迁移，五个用户级服务启动正常；空实例初始化完成 |
| Webhook 直收 | 配置 `data/github/app.env` 与 600 权限密钥文件后按 [deploy/webhook-bt-direct.conf](../../deploy/webhook-bt-direct.conf) 切换公网 HTTPS 直收；无签名请求返回 403，GitHub App Redeliver `ping` 返回 204 |
| 仓库接入与公开额度 | 公开接口接入 `merowl-dev/merowl` `main`（提交 `d04987c`，359 个文件清单快照）；未认证公开 API 在逐文件读取源码时触发 `RATE_LIMIT`（60 次/小时/IP） |
| 安装授权与索引 | `Merowl Pilot` 安装到 `merowl-dev/merowl`（安装 ID `195254752`，权限 `issues: read`、`metadata: read`），完成机器人 `Merowl-Viewer` 与仓库的授权核验；使用安装令牌建立源码索引成功（解析 352 个文件、跳过 6 个） |
| Issue 同步 | 使用安装令牌同步 Issue 成功：2 条（#1 已关闭、#2 打开），安装令牌剩余额度 4996 |
| 远程模型两轮分析与审批 | Issue 中心 #2 使用 `https://api.deepseek.com/v1` 的 `deepseek-chat` 完成两轮分析（两次调用均结算：1627/128 与 1557/291 输入/输出 Token），草稿提交后人工批准（版本 3），反馈记录为正确 |
| 独立复核双模型与计费 | 仓库任务绑定为主模型 `deepseek-chat`（输入 0.04 / 输出 0.30 元每百万 Token，预算 10）与 Issue 独立复核 `glm-5.3-flash`（`https://leeapi.casuainess.cn/v1`，输入 0.15 / 输出 0.50，预算 10）；#2 的分析兼复核两次调用均结算：主模型 1627/118 Token 计 0.00010048 元，复核模型 1486/449 Token 计 0.00044740 元，按各自单价计费 |
| 真实 Issue 事件直收 | GitHub `issues.opened` 与 `issues.labeled` 事件经公网直收并完成验签，Worker 记录事件计划（`matched: true`、`platformWrites: false`，机器人 v8），随后以安装令牌同步 Issue 至 3 条（含新建 #3）；平台写入保持关闭，`MEROWL_GITHUB_AUTO_ANALYZE=0` 未自动调用模型 |
| 恢复切换与回滚演练 | 用服务器当前 `merowl` 的 `pg_dump -Fc` 备份执行 `deploy/restore-user.sh`：预检暂存库恢复并迁移通过（16/16，关键表行数一致，提示 1 条既有未结算调用）；`--apply` 完成备份、改名切换与服务/页面/队列探针检查；`--rollback` 切回 `merowl_before_20261222045441`，保留 `merowl_failed_20261222045454`，服务、初始化状态、页面与探针正常，关键表行数不变 |

本次实测中官方 `deepseek-flash` 与 `deepseek-v4-pro` 为思考型模型（返回 `reasoning_tokens`），在规划/报告阶段耗尽 240/800 输出上限并返回 `OUTPUT_INCOMPLETE`；当前版本未适配思考模型，双模型验证改用非思考的 `deepseek-chat` 与 `glm-5.3-flash`。

## 未执行与待验收

- 集成测试 `tests/integration/issue-center.cjs` 已补充“带凭证计费复核模型通过预览、停用凭证后拒绝”用例。2026-12-22 在本地 Docker 临时 `postgres:17-alpine` 空库执行 `pnpm test:integration` 通过（8/8）；未配置 `REDIS_HOST` 时无需 Redis。复核价格字段为 `numeric(14,4)` 字符串，测试改用数值断言。
- 未使用本地试点数据执行跨机迁移（本次仅用服务器当前库备份验证恢复、切换与回滚）；演练核对后已清理 `merowl_failed_20261222045454`、`incoming/drill-20261222T045430Z.dump`、`backups/pre-restore-20261222045441.dump` 与 `data/pilot-restore.rolled-back-20261222045454`。
- 自动事件排查未开启（`MEROWL_GITHUB_AUTO_ANALYZE=0`），未验证事件命中后自动调用模型分析；思考模型适配未实现。
- 真实 Issue 样本目前只有公开试点仓库的少量工单，未达到测试规范要求的 10 组经许可历史 Issue 与修复 PR；`--live` 未对真实样本执行，避免改变“只发送合成内容”的承诺。
- 平台评论和标签写入继续关闭；发布前停止、部分成功、结果未知和人工确认仅保留既有替身验证，未开展真实写入演练。
