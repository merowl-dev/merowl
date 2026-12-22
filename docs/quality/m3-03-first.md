# M3-03 首批 · 手动 PR 审查与旧报告失效

本批次交付手动同步 GitHub PR、显式关联 Issue、预估并排队审查、生成版本化报告，以及在 PR 新提交、Issue 变化或合并后显示旧报告失效原因。平台写入保持关闭；发行说明与回访草稿、模拟回滚和部分修复结论属于后续批次，本批未实现。设计取舍见 [ADR 0027](../decisions/0027-pr-review.md)，操作步骤见[手动 PR 审查](../pr-review.md)。

## 已交付

- **PR 同步与显式关联**：新增 `github_work.kind='pulls'` 与 PR 同步入口。Worker 只做 GET 读取；列表最多 2 页、200 条 PR，标题 500 字符、正文 20000 字符截断保存；`fixes/closes/resolves #N` 与其他 `#N` 解析为 `fixes`/`refs` 关联并去重，`fixes` 优先。仅对最近 10 个打开 PR 调用 compare；每 PR 最多 80 个文件、单补丁 3000 字符，非法控制字符与路径清理并标记截断；单个 PR compare 失败记录错误码不中断整批，额度耗尽或来源撤权中断整批。关闭/合并 PR 不再 compare，保留上次差异与共同祖先，只更新合并事实。安装授权为 PR 单独申请 `pull_requests: read` 令牌，与 Issue 令牌缓存隔离。
- **预估、确认与队列**：预估固定 PR 的 head/base/merge-base、当前源码索引快照、关联 Issue 摘要与更新时间，证据按变化量排序并在 9000 字节提示预算内裁剪（最多 8 条），预览 10 分钟过期且暂不预留预算。确认校验 PR、快照、Issue、模型路由与凭证版本未变，预留预算并按既有分层额度检查，生成递增版本，同一 PR 同时只允许一个 `queued/sending` 审查；相同请求键重试幂等，不同请求键返回 `ESTIMATE_STALE`。Worker 领取时再次校验权限、PR、快照、Issue、文件、模型与端点策略。失败在发送前释放预留且不扣费，发送后异常或结果不完整记录未知账目等待人工核账，超时扫描处理过期预览、排队与发送。
- **报告与确定性清洗**：模型报告由服务端核对，只接受改动文件内的发现，行号须在补丁新增或上下文行，摘录从补丁重新提取，未知文件与不可核对条目移除并警告；`testsExecuted` 固定 `not_run`，测试路径按规则计算，`urgency` 固定 `unknown`，测试通过或已运行声明被清洗；高风险或证据截断时降级建议，非法输出回退确定性摘要与 `unknown`。无显式关联 Issue 时独立审查，`issue` 为空且不生成需求核对。
- **版本与动态失效**：读取时对照当前 PR、快照、显式关联和 Issue 摘要计算 `stale` 与 `staleReasons`（`PR_REMOVED`、`PR_MERGED`、`PR_CLOSED`、`HEAD_CHANGED`、`BASE_CHANGED`、`MERGE_BASE_CHANGED`、`SNAPSHOT_CHANGED`、`LINK_CHANGED`、`ISSUE_CHANGED`）。重新审查生成新版本，旧版本保留报告与当时的失效原因；已合并或关闭的 PR 不能新建审查。
- **接口、页面与清理**：OpenAPI 增加 PR 同步、列表、详情、预估、确认五个路由；Web 增加「PR 审查」页面（`apps/web/src/PrHub.vue`），支持仓库选择、同步、轮询、关联 Issue、预估、确认与历史报告。仓库解绑清理 `github_pulls`、`github_pull_files`、`github_pull_links` 与 `pull_reviews`。
- **迁移**：[0016_pr_review.sql](../../packages/storage/migrations/0016_pr_review.sql) 放宽 `github_work.kind` 约束，新增 PR、关联、文件、审查表及队列/历史索引。

## 已执行的本地验证

| 项目 | 结果 |
| --- | --- |
| `pnpm check` | 通过。共享包与三个应用类型检查，29 个测试文件 74 项通过；确定性评估 58 项通过（合成 55 + 真实 Issue 3）；生产构建、构建输入、17 份许可与生产页面隔离检查通过 |
| `pnpm check:source` | 通过。3 项扫描工具测试通过，工作区 369 个路径 0 项待复核 |
| `pnpm vitest run apps/worker/github.test.ts packages/core/pr-review.test.ts` | 2 个文件 13 项通过。覆盖 PR 令牌按 `pull_requests` 范围只读申请与缓存隔离、显式关联/补丁截断/单 PR 比较失败容错、最近 10 个打开 PR 限额、额度耗尽中断整批，以及报告解析清洗、降级、路径/行号核对与失效计算 |
| `pnpm test:integration` | 本地 Docker `postgres:17-alpine` 空库（`merowl_identity_test`，端口 55432）通过，8/8。`github.cjs` 在 Issue 中心用例后执行 `pr-review.cjs`：公开/安装授权拒绝、PR 同步幂等与并发、列表与详情、关联、关闭/合并保留差异、比较失败；模型路由/凭证变化失效、预览与确认校验、预算与多层限额回滚、同键并发确认幂等、不同键冲突、单 PR 在途限制；领取策略拒绝、报告清洗与结算、无关联独立审查、排队超时释放、新提交后旧报告 `HEAD_CHANGED` 与新版本、Issue 修改/恢复 `ISSUE_CHANGED`、合并后 `PR_MERGED` 与禁止新建、非管理员/撤权拒绝、解绑后 PR 相关表清空 |
| 迁移 | 空库由迁移 0000 顺序应用到 0016 成功（集成测试夹具） |
| 浏览器页面验收 | 通过（2026-12-22）。隔离 PostgreSQL 17 容器（端口 55433，空库迁移到 0016）加合成数据，本地 API（端口 3100）与生产构建的 Vite preview（端口 4173），headless Chromium 执行 12 步自动化核对；未调用真实 GitHub、模型或 Redis，未产生平台写入。逐张截图保存在本机 `.local/ui-m3-03/shots/`（`.local/` 被忽略，未入库） |

浏览器页面验收使用本机临时脚本和合成仓库数据（无真实凭据），覆盖：登录与 PR 列表（v2/v3 报告、v2 失败、显式关联、已合并、`COMPARE_DENIED`）；报告发现与历史版本切换；旧报告失效提示（`HEAD_CHANGED`）；无显式关联 Issue 的确定性回退报告；已合并与比较失败 PR 的阻断和禁用状态；仓库下拉 Enter/ArrowDown/ArrowUp/Escape 键盘操作、空仓库与搜索无匹配空状态；预估预览展开证据、取消、临时 `ai_limits` 触发预算不足、程序化双击确认只产生一次请求、排队状态与轮询到第 3 版完成；浅色与深色主题；`prefers-reduced-motion: reduce` 下过渡压缩且不启动主题涟漪；1360、1024、768、390、350 像素无横向溢出与 350 长标题换行；移动抽屉打开与 Escape 关闭（含焦点与 `inert`）；关闭 API 后断连提示、重启 API 刷新恢复；只读成员无「PR 审查」入口且接口返回 403。验收期间页面异常为空，控制台仅出现预期的 401、429、403 HTTP 日志。「PR 审查」页面沿用现有控制台仅提供中文文案，无独立英文界面；本页无导出与模拟标识入口，相关项不适用。

## 未执行与原因

- **真实服务器升级、GitHub App 权限与真实模型 PR 审查**：未获授权修改服务器或 GitHub App，且当前试点安装仅有 `issues: read`、`metadata: read`，需维护者在 GitHub App 增加 `Pull requests: Read` 并重新核验仓库后才可使用安装授权同步 PR；公开同步受匿名额度限制。因此本批未在服务器执行升级，也未用真实仓库和模型跑一次 PR 审查。
- **真实 Redis/BullMQ 端到端队列**：集成测试未设置 `REDIS_HOST`（测试规范要求另起同配置 Worker），`startPrReviews` 通过存储层 `confirm/claim/finish/expired` 状态机验证；页面验收的排队与完成轮询也由存储层状态驱动，真实 Redis 上队列入队、Worker 消费与模型 HTTP 调用尚未联合执行。
- **已有数据 0015→0016 升级演练**：迁移仅放宽 `github_work.kind` 检查并新增表/索引，未对已有数据的库单独执行上版升级备份/回退演练；正式升级前仍须按[发布手册](release.md)备份并在隔离副本验证。
- **发行说明与回访草稿、模拟回滚、部分修复结论、跨版本发现跟踪、自动机器人 PR 审查与行内通知**：均不在本批范围，未实现。
