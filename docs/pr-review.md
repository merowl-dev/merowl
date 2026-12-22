# 手动 PR 审查

本页对应 M3-03 首批：在一个已接入 GitHub 的仓库中手动同步 PR、显式关联 Issue、预估并排队一次本地审查，查看版本化报告与失效原因。首版平台写入保持关闭，不向 GitHub 评论、批准或合并，也不替代维护者决定；发行说明、回访草稿、模拟回滚与部分修复结论尚未包含在本批。

## 前置条件

1. 数据库已迁移至 0016，API、Worker 与 Web 使用同一版本。升级前停止写入并备份，见[开发手册](development.md)与 [ADR 0027](decisions/0027-pr-review.md)。
2. 仓库已通过 GitHub 接入并连接项目，且已有一个非 `manifest` 的当前源码索引快照（「项目仓库 → 查看代码 → 建立源码索引」）。没有索引时审查会返回 `INDEX_REQUIRED`。
3. 模型与用量中至少有一个启用、端点已允许的模型，并按需绑定仓库任务 `pr` 或 `default`。模型路由变化会使已有预估失效。
4. Issue 同步至少包含 PR 标题或正文中显式引用的 Issue，且该 Issue 仍为 open。没有同步对应 Issue 时返回 `ISSUE_SYNC_REQUIRED`，Issue 已关闭时返回 `ISSUE_STALE`。
5. 使用安装授权同步 PR 前，需要在 GitHub App 设置中授予 `Pull requests: Read` 并重新核验仓库授权。当前试点安装仅授予 `issues: read` 与 `metadata: read`，安装授权同步 PR 会失败；也可以选择公开同步，但受匿名 API 额度限制。

PR 同步令牌只申请 `pull_requests: read`，与 Issue 同步的令牌缓存按范围隔离；Worker 只执行 GET 读取。

## 使用步骤

1. 进入「PR 审查」，选择已接入 GitHub 的仓库。
2. 点击「同步 PR（公开）」或「同步 PR（安装授权）」。同步在后台 Worker 执行，页面会定时刷新本地列表；也可手动点「刷新」。
3. 在左侧列表选择 PR。详情展示 PR 元数据、目标分支、共同祖先、显式关联 Issue、改动文件和补丁。标题/正文中的 `fixes/closes/resolves #N` 标为 `fixes`，其他 `#N` 标为关联（`refs`），`fixes` 优先；同一关联编号只保留一条。
4. 在「手动审查」中选择模型、关联 Issue（默认自动选择 `fixes` 优先的第一条；没有关联时只能独立审查）和可选关注点，点击「预估审查」。
5. 核对预估输入/上限 token、预留金额、固定快照、纳入文件数和证据摘录。预估 10 分钟内有效，期间不预留预算。
6. 点击「确认并排队审查」。确认后会校验 PR、共同祖先、快照、关联 Issue、模型路由与凭证版本没有变化，预留预算并生成版本号；同一 PR 已有排队或执行中的审查时返回 `REVIEW_IN_PROGRESS`。相同请求键重试幂等，不同请求键不能复用已有确认。
7. Worker 认领任务后调用一次已允许的单模型端点，完成时结算费用并保存报告。页面轮询详情直到任务结束；失败、未知或超时会显示原因。

## 报告含义

- **审批建议**：`approve` 建议合入、`attention` 建议关注、`changes` 建议修改、`defer` 暂缓合入、`unknown` 无法判断。发现高风险时服务端会把 `approve` 降为 `changes`，证据不完整时降为 `attention`；非法模型输出回退为确定性摘要与 `unknown`。
- **紧急程度**：固定为 `unknown`。本版没有生产影响数据，不能从代码推断线上紧急度。
- **测试**：`testsExecuted` 固定为 `not_run`，没有执行仓库脚本或测试。模型输出中声称测试通过或运行过测试的句子会被移除，并在警告中说明；`testsChanged` 由改动路径规则确定性计算。
- **发现**：只接受改动文件路径的条目，行号必须能在补丁的新增行或上下文行中核对，摘录由服务端从补丁重新提取；未知文件与无法核对的发现会移除并记录警告。
- **关联 Issue**：报告固定关联 Issue 的标题、编号和更新时间；没有显式关联时 `issue` 为空，不生成需求核对和验收点，并提示未显式关联。
- **证据范围**：改动文件按变化量优先，最多 8 条证据，提示总预算 9000 字节；目标分支上下文来自当前源码索引快照，补丁和文件超出上限时标记截断。

## 失效原因

旧报告不会被静默改写；读取时会和历史版本一起返回 `stale` 与 `staleReasons`，重新审查生成新版本并更新最新报告：

| 原因码 | 含义 |
| --- | --- |
| `PR_REMOVED` | 同步记录中没有该 PR |
| `PR_MERGED` | PR 已合并，仅记录合并事实 |
| `PR_CLOSED` | PR 已关闭但未合并 |
| `HEAD_CHANGED` | PR 最新提交变化 |
| `BASE_CHANGED` | 目标分支基点变化 |
| `MERGE_BASE_CHANGED` | 共同祖先变化 |
| `SNAPSHOT_CHANGED` | 当前源码索引快照变化 |
| `LINK_CHANGED` | 原关联 Issue 不再出现在显式关联中 |
| `ISSUE_CHANGED` | 关联 Issue 标题、正文、状态或更新时间变化 |

对新提交重新审查后，旧版本仍在历史中并保留当时报告和失效原因；已合并的 PR 不能新建审查，但会保留此前报告与合并事实。

## 同步与证据上限

- 列表最多读取 2 页、每页 100 条 PR（最多 200 条），标题截断 500 字符、正文截断 20000 字符。
- 仅比较最近 10 个打开 PR 的共同祖先与差异；其余打开 PR 标记 `COMPARE_LIMIT`，需等后续同步或待其进入最近 10 个范围。关闭和合并的 PR 不调用 compare，保留上次已抓取的差异。
- 单个 PR 最多 80 个文件，单补丁超过 3000 字符或含非法控制字符会被截断并标记；非法路径文件跳过并标记截断。单 PR compare 失败记录 `COMPARE_DENIED`、`COMPARE_UNAVAILABLE` 或 `COMPARE_INVALID`，不中断其他 PR；遇到 `RATE_LIMIT` 或来源撤权会中断整批并保留旧列表。
- 同步任务每仓库同时只允许一个 queued/running 任务；已存在待处理任务时再次手动同步返回 `SYNC_IN_PROGRESS`。同一幂等键重试返回原任务。
- PR 事件命中机器人规则时会排队一次 PR 同步，但自动调用模型仍受 `MEROWL_GITHUB_AUTO_ANALYZE` 与人工确认约束，当前默认只同步不审查。

## 常见错误

| 错误码 | 处理 |
| --- | --- |
| `INDEX_REQUIRED` | 先在「查看代码」建立源码索引 |
| `COMPARE_UNAVAILABLE`、`COMPARE_LIMIT` | 重新同步 PR，或选择最近同步的打开 PR |
| `NO_EVIDENCE` | 该 PR 没有可用文件差异，不能审查 |
| `ISSUE_NOT_LINKED` | 所选 Issue 未在 PR 标题或正文中显式关联 |
| `ISSUE_SYNC_REQUIRED`、`ISSUE_STALE` | 同步 Issue 并确认其仍为 open 后重新预估 |
| `PR_MERGED`、`PR_CLOSED` | 已关闭/合并 PR 仅保留记录，不能新建审查 |
| `BINDING_CHANGED`、`CREDENTIAL_CHANGED`、`MODEL_DISABLED` | 模型路由或凭证变化，刷新后重新预估 |
| `BUDGET_EXHAUSTED` | 模型或分层额度不足，调整预算或等待释放 |
| `ESTIMATE_STALE` | 预估过期或 PR/快照/Issue 已变化，重新预估 |
| `REVIEW_IN_PROGRESS` | 等待该 PR 当前审查结束 |
| `CONTEXT_LIMIT` | 证据超出提示上限，减少关注点或等待新快照/分拆 PR |
| `POLICY_DENIED` | 模型端点不在允许范围或权限已变化 |
| `IDEMPOTENCY_CONFLICT` | 请求标识冲突，使用新的请求键重新操作 |

## 升级与回退

升级前停止 API 与 Worker，备份数据库后执行 `pnpm db:migrate` 至 0016，统一升级 API、Worker 与 Web。旧版 Worker/API 不认识 `github_work.kind='pulls'`，不能与新版混跑。回退时停止服务并保留审查记录与审计；旧版没有 PR 审查表和对应约束，应停止写入后按[恢复手册](quality/release.md)还原迁移前备份，或保留新版继续运行。仓库解绑会删除该仓库的 PR 同步、关联、文件和审查历史。

[ADR 0027](decisions/0027-pr-review.md) · [首批验收记录](quality/m3-03-first.md)
