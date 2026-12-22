# 工程专题 02 · PostgreSQL 详细设计

[领域边界](../modules.md) · [工程总览](../architecture.md) · [可执行表定义](schema.sql) · [约束测试](checks.sql)

这是 v0.1 目标模型的验证稿。31 张表对应 11 个写入所有者，按 M1 至 M3 分批实施。当前运行时包含独立探针和 [M1-02 七表迁移](../../packages/storage/migrations/0000_identity.sql)和[M1-03 本地接入迁移](../../packages/storage/migrations/0001_local_git.sql)。[0002 快照增量索引](../../packages/storage/migrations/0002_code_index.sql) 增加 code_artifacts、独立快照和发布指针。专用队列表与设计稿的差异见 [ADR 0008](../decisions/0008-local-git.md)。设计 SQL 使用隔离的 merowl_review schema，未加入容器初始化或应用迁移。字段类型、空值、外键和索引以本目录 SQL 为准。

[迁移 0003](../../packages/storage/migrations/0003_graph_ai.sql) 添加 snapshots.graph、ai_models、code_questions 和 ai_attempts。预览十分钟过期，确认后独立记录尝试、预留与用量。问题和参考材料通过复合外键跟随快照删除，记账行与持有额度独立保留。见[问答 ADR](../decisions/0010-model-questions.md)。

## 一、关系与主查询路径

```mermaid
erDiagram
  USERS ||--o| INITIALIZATION : initializes
  USERS ||--o{ SESSIONS : opens
  USERS ||--o{ MEMBERS : joins
  WORKSPACES ||--o{ MEMBERS : scopes
  WORKSPACES ||--o{ PROJECTS : owns
  WORKSPACES ||--o{ INSTALLATIONS : grants
  PROJECTS ||--o{ REPOSITORIES : groups
  INSTALLATIONS o|--o{ REPOSITORIES : authorizes
  REPOSITORIES ||--o{ SNAPSHOTS : pins
  SNAPSHOTS ||--o{ SYMBOLS : indexes
  REPOSITORIES ||--o{ KNOWLEDGE_VERSIONS : records
  WORKSPACES ||--o{ BOTS : configures
  BOTS ||--o{ POLICIES : binds
  REPOSITORIES ||--o{ POLICIES : scopes
  REPOSITORIES ||--o{ WORK_ITEMS : tracks
  WORK_ITEMS ||--o{ REVISIONS : versions
  WORK_ITEMS ||--o{ ITEM_LINKS : relates
  REVISIONS o|--o{ TASKS : inputs
  POLICIES o|--o{ TASKS : controls
  SNAPSHOTS o|--o{ TASKS : fixes
  REPOSITORIES ||--o{ TASKS : owns
  INSTALLATIONS ||--o{ DELIVERIES : deduplicates
  TASKS ||--o{ OUTBOX : schedules
  TASKS ||--o{ REPORTS : produces
  REPORTS ||--o{ CITATIONS : references
  REPORTS ||--o{ FEEDBACK : receives
  REPORTS ||--o{ EXPORTS : packages
  REPORTS ||--o{ ACTIONS : proposes
  WORKSPACES ||--o{ AUDIT_EVENTS : records
```

```mermaid
erDiagram
  WORKSPACES ||--o{ PROVIDERS : owns
  PROVIDERS ||--o{ CREDENTIALS : isolates
  PROVIDERS ||--o{ MODEL_BINDINGS : routes
  CREDENTIALS o|--o{ MODEL_BINDINGS : supplies
  REPOSITORIES ||--o{ MODEL_BINDINGS : permits
  MODEL_BINDINGS ||--o{ MODEL_CALLS : executes
  TASKS ||--o{ MODEL_CALLS : attempts
  WORKSPACES ||--o{ BUDGETS : limits
  BUDGETS ||--o{ RESERVATIONS : holds
  MODEL_CALLS ||--o{ RESERVATIONS : allocates
```

### 数据约定

- 范围内的实体以 UUID 和所属空间、仓库组成复合键。外部数字编号不能作为跨仓库标识。队列携带全局唯一 task ID，消费者先解析范围，再以复合键读写。所有用户请求从会话和有效成员关系确定空间，不能信任客户端传入的空间 ID。
- 复合外键只防止错误关联，不保护查询结果。读接口、后台任务、缓存、文件与导出都要重新授权。本稿未启用行级安全策略，开放多租户前需验证受限数据库角色、行级隔离及跨空间读写。
- 时间统一用 timestamptz，传输使用带时区的 ISO 8601。金额用 numeric(20,8) 加币种，接口传十进制字符串。未知费用为 NULL，零费用显式记录 0。
- input_ref、body_ref、correction_ref 指向按空间和仓库隔离的受控内容。M1 建议使用持久化卷和不可变对象键。先暂存内容再提交引用，回收未引用的过期暂存对象；下载时重新鉴权。secret_ref 指向独立密钥存储中的版本，禁止写入明文。Git 副本、文件内容与整段调试请求均不放入队列。

## 二、数据字典与写入所有者

| 所有者 | 表 | 字段语义与访问规则 |
| --- | --- | --- |
| identity | users | login、email 分别不区分大小写唯一，入口明确选择用户名或邮箱。当前为本地账号，禁用后拒绝新会话 |
| identity | initialization | 单例记录首位管理员。仅在部署凭据核验通过后插入，与空间初始化同事务 |
| identity | sessions | 仅存 token_digest。按用户批量撤销，读时检查到期、撤销及用户状态 |
| access | workspaces | 空间为租户边界，首版创建一个默认空间 |
| access | members | 每人每空间一行，部分唯一索引限制最多一个在任所有者。转移时锁空间并保证提交后仍有所有者 |
| projects | projects | 项目属于空间，名称仅作展示。多仓库查询后置 |
| projects | installations | 平台、站点、应用与远端安装标识定位有效授权；一个安装在首版只绑定一个空间 |
| projects | repositories | 本地 mount_key 与远端安装加仓库 ID 二选一。解绑将状态置 revoked 并递增 generation，新授权创建新记录 |
| projects | snapshots | 同仓库、授权世代、commit_oid 唯一。分支是解析输入，报告固定提交 |
| automation | bots | 机器人实例和归属。模板在首版作为初始化输入 |
| automation | policies | 版本化的生效配置，含模式和来源摘要。变更时锁仓库，退役旧版并插入新版。JSON 禁止包含密钥 |
| work | work_items | manual、issue、pr 三类。只对平台对象使用远端编号，内部进度与平台开关分开 |
| work | revisions | 同一工作项追加版本，保存输入引用、摘要与接收时间。PR 内容包含 base 和 head 提交号 |
| work | item_links | 同仓库内有向多对多，关系及确认状态与来源对象配对。候选不能驱动自动关闭 |
| jobs | deliveries | 记录安装范围内的投递 ID，验签后登记。一个事件可触发多任务，用各自请求键防重复 |
| jobs | tasks | 请求键、输入摘要、授权世代、运行来源、策略及快照。非分析类任务可无工作项。租约仅在 running 存在 |
| jobs | outbox | 任务待投递意图，按 ready_at 扫描未发送项。event_key 包含投递类型与轮次，保留重投次数 |
| knowledge | symbols | 快照、解析器版本、路径、起始行和符号定位首版索引。精确重载或同一行同名符号需在解析器落地前补列偏移 |
| knowledge | knowledge_versions | 稳定 entry_id 与递增版本；每次确认、复核或停用均追加。先取截点时的最新版本再判断状态，防止旧规则复活 |
| inference | providers | 协议、地址和允许数据范围；端点不能含凭证 |
| inference | credentials | 同服务商可有多个独立密钥引用，停用不删除历史账目 |
| inference | model_bindings | 仓库授权的服务商、凭证、模型和能力快照。仅无需认证的已批准端点允许空凭证 |
| inference | model_calls | 任务步骤与尝试序号唯一，记录价格版本、计量来源和实际费用。重试另建尝试 |
| inference | budgets | 范围键由服务端按层级及资源 ID 生成。周期为左闭右开，相同范围及币种的周期不得重叠，创建时由应用持锁检查 |
| inference | reservations | 一次调用可占用多个层级额度，每层一次。closed_at 控制仅释放或结算一次 |
| assessment | reports | 每个任务可有多份不可变版本。确认生成新版本。L4 必须记录确认人，应用另查当前角色及来源授权 |
| assessment | citations | 报告内有序代码证据。允许对比同仓库的多份快照，逐条校验许可版本、路径和行范围 |
| assessment | feedback | 同一成员对同一报告版本一条评价，纠正内容独立保存。模拟与线上按任务来源分开统计 |
| assessment | exports | 记录导出人、报告、清单版本与失效时间。按报告重建包，不向未授权用户提供永久链接 |
| delivery | actions | action_key 由平台目标、动作类型和逻辑位置组成。target_version 区分更新，remote_ref 保存远端标识。只有实时且获准的动作可入表 |
| audit | audit_events | 追加主体、目标、动作和结果。不存正文和密钥，自动任务通过受控目标引用追溯 |

## 三、事务、幂等与索引

1. **任务登记**。平台投递、工作项修订、任务、待投递记录同事务提交。手动请求的幂等键带操作者和操作类型；事件请求键带安装、对象、修订和任务类型。同键同摘要返回已有任务，异摘要拒绝。明确重跑使用新请求键。重复通知即使投递号改变也要对照实际对象版本。
2. **异步执行**。按 outbox_pending 领取待投递记录，队列确认后记录 sent_at。崩溃可能重投。Worker 用条件更新将 queued 切换为 running，并写新租约及截止时间。完成提交要求租约仍匹配且未过期、任务未取消、仓库有效且世代一致。过期租约由 expired_leases 扫描。对结果未知的外部操作先核对。
3. **授权与预算**。每个模型步骤在同一事务按固定顺序锁定所有命中预算，校验币种、范围、周期和剩余额度。对每层执行带 held + spent + 预计值不超过 ceiling 条件的更新。任何一层失败则全部回滚。外部请求在提交后执行。按调用及未关闭预留行结算，状态未知不释放。实际超预估仍记录真实费用并阻止新增超限调用。跨层统计只汇总 model_calls，避免多次计费。
4. **历史模拟**。修订、知识和索引从指定提交与截点构造。历史数据后补且无法证明当时可见的内容排除出评测。反馈与新知识不可倒灌。读取 symbol_lookup 和 knowledge_asof 时带完整范围；报告历史按 task_history 的时间与 ID 游标分页。
5. **写回**。发布前读当前权限、输入版本、绑定与运行模式。对同一逻辑目标串行处理，复用先前回执。远端响应丢失标 unknown，先核对再重试。旧版本、模拟、观察和本地任务禁止写回。数据库唯一约束不能单独保证远端只执行一次。

## 四、交付批次、验证与恢复

### 身份与 API 设计对迁移的补充

异步执行、预算核账和快照索引的新增需求另见[专题 05–07 数据差异](../runtime/acceptance.md)。调度轮次、步骤检查点、索引发布指针、模型回执和知识可见时间均需按任务分批迁移。31 张表的验证稿不具备完整运行能力。

设计验证 SQL 保留原样。以下差异须在对应正式迁移实现，不能直接使用验证稿交付。

- M1-02 按[身份设计](../auth.md)补充 sessions.created_at、sessions.last_seen_at 和 users.password_changed_at（或等效凭据版本），并明确并发登录与改密的锁顺序。绝对期限沿用 expires_at。匿名及无空间的安全事件使用独立受限日志，不伪造工作空间或成员。
- M1-03 起，未分配 repo_id 的仓库接入请求不能依赖 tasks 的仓库内唯一键。按[接口规范](../api/README.md)增加空间级操作登记，建议唯一键覆盖空间、主体、操作、资源范围和请求键，记录摘要、结果引用及过期时间。登记与业务写入同事务，响应按当前授权重建。
- 估价、审批及后续策略编辑需记录版本绑定、审批人和有效期；不能仅凭客户端确认字段执行。现有任务键和平台动作键继续作为业务去重约束。

| 任务 | 表及实施内容 |
| --- | --- |
| M1-02 | users、initialization、sessions、workspaces、members、projects、audit_events。先验证单例初始化、登录和空间边界 |
| M1-03 / 04 | installations、repositories、snapshots、tasks、outbox、symbols 等依赖表。通过分步迁移补充后续分析所需外键，首期不创建空 GitHub 安装记录 |
| M1-05 / 06 | 配置、工作项、模型与计量、报告及引用。高风险范围先使用可验证的单一预算 |
| M2 / M3 | 历史知识、反馈、导出、分层预算、关联、平台投递与动作。后续按用例补充审查发现、发行回访、调试留存和授权细分表 |

在全新临时数据库中依次执行以下命令。不要对正在运行的业务库执行设计 SQL。

```sh
psql -v ON_ERROR_STOP=1 -d merowl_design_test -f docs/database/schema.sql
psql -v ON_ERROR_STOP=1 -d merowl_design_test -f docs/database/checks.sql
psql -v ON_ERROR_STOP=1 -d merowl_design_test -f docs/database/runtime-checks.sql
```

建表脚本在独立事务创建一次性 schema，重跑用新的空库。检查脚本失败即报错，成功后回滚测试数据。发布迁移时由 storage 维护 Drizzle 模型与受审 SQL，先备份、验证空库升级和现有探针库升级，校验回执与外键后切换。失败时回滚未提交事务；已提交的破坏性变更从备份恢复到隔离库，校验后切回，重新授权前暂停消费和对外操作。

当前验证范围为建表、外键、唯一性、检查约束和单连接预算条件。仍须在 PostgreSQL 17 多会话环境验证最后一份额度竞争、所有者转移、领取租约、撤权与完成竞态；在真实 Redis 与平台环境验证投递恢复和远端核对。业务状态转移、角色、历史可见性、密钥托管与文件授权均不能靠本 SQL 自动保证。

## 两轮问题分析

[迁移 0004](../../packages/storage/migrations/0004_investigations.sql) 在 code_questions 增加 analysis_id、phase、context、result。每次分析每阶段最多一行。analysis_reviews 按报告和版本追加，随报告级联删除。恢复方式见 [ADR 0011](../decisions/0011-investigations.md)。

## M2-01 项目知识库

[迁移 0005](../../packages/storage/migrations/0005_knowledge.sql) 增加项目知识及私人提问。恢复见 [ADR 0012](../decisions/0012-project-knowledge.md)。

## M2-01 知识来源与继承

[迁移 0006](../../packages/storage/migrations/0006_lineage.sql) 增加 origin 和 review_reason。待复核记录 active=false。恢复见 [ADR 0013](../decisions/0013-knowledge-sources.md)。

## M2-01 知识中心

[迁移 0007](../../packages/storage/migrations/0007_knowledge_decisions.sql) 保存裁决和当时的规则对。升级与恢复见 [ADR 0014](../decisions/0014-knowledge-hub.md)。

## M2-01 批量提取与资料导入

[迁移 0008](../../packages/storage/migrations/0008_intake.sql) 新增外部资料、批次、规则来源、子任务顺序及候选审核状态，恢复步骤见 [ADR 0015](../decisions/0015-intake.md)。

## M2-02 模型策略

[迁移 0009](../../packages/storage/migrations/0009_model_policy.sql) 增加独立凭证、模型绑定、跨层额度和调用元数据。恢复流程见 [ADR 0017](../decisions/0017-model-policy.md)。

## 机器人管理首批

[迁移 0010](../../packages/storage/migrations/0010_bots.sql) 增加实例、主绑定、修订记录和账本关联。回退策略见 [ADR 0018](../decisions/0018-bots.md)。

## 机器人管理第二批

[迁移 0011](../../packages/storage/migrations/0011_bot_ops.sql) 新增空间模板、事件记录、一次性授权挑战和仓库映射。恢复流程见 [ADR 0019](../decisions/0019-bot-operations.md)。

## M3-01 GitHub 公开试点

[迁移 0012](../../packages/storage/migrations/0012_github_sync.sql) 增加远端身份、持久队列与 Issue 快照。回退见 [ADR 0020](../decisions/0020-github.md)。

## M3-02 Issue 与审批

0013 增加 repository_jobs.grant_id、issue_cases 和 issue_decisions。0014 增加 issue_auto 和同一来源版本的发布唯一索引。升级前暂停 API 与 Worker，确认任务空闲，备份数据库，核对没有同一来源的多份在途或已发布记录。按顺序迁移后重启。回退时停止服务，保留审批与未知发布清单，恢复迁移前备份和配套代码。回退无法撤销 GitHub 写入，先人工对账，保持写入关闭。

## M3-02 第五批

0015_refine 扩展 code_questions_phase_check，允许 plan、refine 和 report，保留每个分析每阶段唯一约束。升级前暂停任务并备份，先迁移再启动 API 与 Worker。旧版查询不能正确处理 refine，若已存在该阶段记录，请恢复配套旧版备份到独立库，勿删除分析与计费记录。回退前取消独立复核路由或保持分析暂停。

## M3-03 手动 PR 审查首批

[迁移 0016](../../packages/storage/migrations/0016_pr_review.sql) 放宽 `github_work.kind` 以加入 `pulls`，新增 `github_pulls`、`github_pull_links`、`github_pull_files` 与 `pull_reviews` 表，并增加 PR 同步唯一部分索引、审查版本唯一索引、历史索引和排队索引。`pull_reviews` 复用 `ai_attempts` 预留记录，报告与费用随审查版本保留，随仓库解绑删除。升级前停止 API 与 Worker、确认无在途任务并备份；旧版进程不认识 `pulls` 任务类型，需统一升级。回退时停止服务并保留审查与计费记录，旧版无对应表，应按[发布手册](../quality/release.md)还原迁移前备份到独立库，或保留新版；恢复与验证见 [ADR 0027](../decisions/0027-pr-review.md)。
