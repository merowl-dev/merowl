# 工程设计 · 自托管试点

[需求基线](v0.1-plan.md) · [任务清单](backlog.md) · [专题 06](identity-deployment.md)

技术基线见 [ADR 0001](decisions/0001-baseline.md)。当前已建立 Web、API、Worker 三个应用，已接入身份与空间接口、七表迁移及队列探针，见 [ADR 0007](decisions/0007-identity-slice.md)。正式后台与本地仓库初版实现边界见 [ADR 0008](decisions/0008-local-git.md) 与 [ADR 0009](decisions/0009-snapshot-browser.md)。模块地图、兼容 SDK、问答与单模型预算见 [ADR 0010](decisions/0010-model-questions.md)。两轮排查与反馈见 [ADR 0011](decisions/0011-investigations.md)。下文业务数据、模块和接口为目标设计，未完成容器部署验收。

独立的[Vue 交互原型](ui-prototype.md)使用内存示例，见 [ADR 0005](decisions/0005-ui-prototype.md)。运行检查页及后端契约保持原状。

[专题 09](quality/README.md)定义分层测试、验收编号和交付条件。发布与回退按[操作手册](quality/release.md)执行。决策见 [ADR 0006](decisions/0006-quality-release.md)。

## 架构与选型

采用模块化单体，共用领域逻辑，API 与 Worker 独立运行。API 处理短请求和授权，Worker 执行耗时扫描与模型任务。两者共用 PostgreSQL，Redis 负责队列。首版不拆微服务、不引入独立向量数据库。

| 部位 | 技术基线 | 取舍及验证 |
| --- | --- | --- |
| 工作区 | TypeScript、Node.js、pnpm workspace | 前后端共享任务和报告类型。锁定运行时与依赖前先验证构建、测试和容器镜像 |
| 后台 | Vue 3、Vite | [鉴枢玻璃外壳与 Merowl 紫色品牌层](design-system.md)，统一实现接入、运行、报告页面 |
| 服务 | NestJS、Fastify、Zod | 模块区分授权、仓库、任务、模型。统一校验边界输入，先测原始事件验签与追踪 ID |
| 存储与调度 | PostgreSQL、Drizzle、Redis、BullMQ | 数据库为任务事实来源。验证事务并发、重启和重投。运维成本高于单进程，沿用统一标准部署 |
| 分析 | Git 提交读取、文本索引、可替换语言解析器 | 先让五语言小样例暴露引用解析缺口，再选解析器。向量是增强选项 |
| 质量与部署 | Vitest、容器集成测试、Docker Compose | 模拟模型支撑确定性测试；真实本地模型和平台单独验收 |

## 任务、推理与代码证据

[ADR 0004](decisions/0004-analysis-runtime.md) 记录跨模块决策。阅读[专题 05 · 任务调度](async-events.md)了解租约与丢失恢复，阅读[专题 06 · AI 服务](ai-runtime.md)了解模型选择与费用核算，阅读[专题 07 · 代码与知识](retrieval.md)了解快照、索引和引用校验。三者共享[内部结构契约](runtime/contracts.json)和[联合验收](runtime/acceptance.md)。业务队列和接口处于设计阶段，现有部署探针不使用该契约。

## 两条入口，共用一条分析流程

```mermaid
flowchart TD
  L[本地手填问题] --> A[API 授权与任务登记]
  G[GitHub 事件] --> V[验签与投递去重]
  V --> A
  A --> DB[(PostgreSQL)]
  DB --> D[待投递记录转发]
  D --> Q[Redis 任务队列]
  Q --> W[Worker]
  W --> S[只读提交与项目索引]
  S --> P[证据筛选与模型策略]
  P --> M[预算预留与授权模型调用]
  M --> R[引用核验与报告版本]
  R --> DB
  R --> X[预览、反馈与导出]
  R --> H[独立写入检查]
  H --> Y[获准的 GitHub 动作]
```

1. 本地管理员将指定 Git 仓库只读挂载给 Worker。后台选择挂载标识，拒绝任意主机路径。只读提交树，拒绝越界链接和未授权子模块，不执行仓库脚本。GitHub 适配器校验安装、仓库与事件，按授权取得只读副本。两条入口输出相同的仓库快照标识。
2. 请求携带来源、操作者、对象版本、运行模式和配置版本。任务和待投递记录同事务保存。队列只传任务标识；消费者重读归属、有效授权和取消状态，重复投递不会重新创建同一结果。
3. 固定提交后检索模块、规则、代码与测试。历史模拟额外固定时间截点，禁用截点后知识与反馈。模型只接收获准的片段。引用必须能回到目标提交的文件及行号或符号，否则删除该引用并降低证据等级。
4. 费用预估超阈值进入待确认。每次调用在同一事务按固定顺序预留所有适用层级额度，整笔成功才允许发送。每次模型尝试独立记账，响应不明标待核账，禁止盲目重试扣费。无模型时返回可用的索引与配置提示。
5. 输出开发者报告、提出者回复草稿和拟执行动作，三者分别检查可见范围。只有 GitHub 实时任务能进入写入检查。发布前重新核对权限、对象版本和操作策略；写入结果未知先查平台，不能确认则等待人工处理。

## 代码边界

完整模块职责、分层、静态依赖和跨域用例见[工程专题 01](modules.md)与 [ADR 0002](decisions/0002-module-boundaries.md)。下表描述目标结构，按用例提取共享包。

| 目录 | 职责 |
| --- | --- |
| apps/web | 初始化、仓库、分析、报告、调试与诊断 |
| apps/api | 登录会话、资源授权、内部 HTTP、Webhook |
| apps/worker | 队列执行、取消、重试、任务状态 |
| packages/contracts | Web 与 API 共享的传输结构，不包含领域实体或存储模型 |
| packages/core | 领域规则、应用流程和外部能力端口，包含模型路由、预算及发布规则。公开 API、MCP 后续复用应用服务 |
| packages/sources | 本地 Git 与 GitHub 的版本解析、目录、文件、差异读取。平台评论与标签使用单独写接口 |
| packages/analysis | 语言解析、检索算法、引用校验、任务包渲染 |
| packages/ai | 模型协议适配、受控凭证解析、用量转换 |
| packages/storage | 数据迁移、按领域实现存储端口和事务、保存待投递意图 |
| deploy、tests/fixtures | Compose、升级恢复说明、五语言与事件样本 |

## 核心数据关系

下图仅展示主流程。完整数据字典、约束、迁移与验证见[工程专题 02](database/README.md)。

```mermaid
erDiagram
    USER ||--o{ MEMBER : joins
    WORKSPACE ||--o{ MEMBER : scopes
    WORKSPACE ||--o{ PROJECT : owns
    PROJECT ||--o{ REPOSITORY : contains
    REPOSITORY ||--o{ SNAPSHOT : pins
    SNAPSHOT o|--o{ KNOWLEDGE_VERSION : supports
    REPOSITORY ||--o{ WORK_ITEM : tracks
    WORK_ITEM ||--o{ REVISION : versions
    REVISION o|--o{ TASK : inputs
    SNAPSHOT o|--o{ TASK : pins
    REPOSITORY ||--o{ TASK : scopes
    TASK ||--o{ MODEL_CALL : costs
    TASK ||--o{ REPORT : produces
    REPORT ||--o{ FEEDBACK : receives
    REPORT ||--o{ ACTION : proposes
```

| 记录组 | 最少字段与约束 |
| --- | --- |
| 空间、成员、项目 | 成员唯一键为空间和用户。资源关联用同空间复合外键，权限由服务端从会话和成员关系解析 |
| 集成、仓库、快照 | 来源类型、挂载标识或安装与远程仓库 ID、授权状态、提交号、索引版本。缓存键含空间、仓库、提交及权限范围 |
| 机器人、绑定、知识 | 每仓库一个有效主绑定，保存配置版本。知识保存出处、版本、可见范围、确认人与状态 |
| 任务、投递 | 任务号、来源、操作者、快照、截点、运行模式、配置版本、状态。平台事件按安装与投递号去重，手动请求按空间、仓库及含操作者的请求键去重 |
| 凭证、预算、模型调用 | 密文引用、允许范围、计价版本、币种、预留和结算、尝试号、用量来源及脱敏摘要。主密钥独立于数据库 |
| 报告、反馈、动作 | 证据等级、报告版本、作者、纠正理由。动作按仓库、目标、动作类型及目标版本去重，保存远端评论 ID 和执行结果 |
| 审计与导出 | 主体、时间、目标、操作、结果。迁移清单含格式版本、来源版本、资源列表和校验信息，排除令牌、密钥和代码副本 |

## 身份、授权与 HTTP 契约

[ADR 0003](decisions/0003-auth-api.md) 记录会话与接口选择。[专题 03](auth.md) 规定主体、作用域及撤权，[专题 04](api/README.md) 规定实际路径、状态码与重试策略。M1-02 以 [OpenAPI](api/openapi.yaml) 和[联调验收](api/acceptance.md)为准。

业务路由统一使用 /api/v1，既有 /api/health/live 保持不变。工作空间由路径显式选择。Cookie 只标识登录会话，所有业务请求按主体与目标资源重新鉴权。Webhook 校验独立于浏览器身份。公开 API、个人令牌与 MCP 本期不开放。

任务状态为待确认、已排队、运行中、成功、部分完成、失败、已取消。发布结果单独保存。未登录、无权、版本冲突、预算不足和依赖不可用需提供不同的恢复提示。报告中不把任务成功当作根因确认。


## M2-01 项目知识库

项目知识库、审核与两轮分析的边界见 [ADR 0012](decisions/0012-project-knowledge.md)。

## M2-01 知识来源与继承

索引派生目录、源文件继承及单轮提取和问答详见 [ADR 0013](decisions/0013-knowledge-sources.md)。

## M2-01 知识中心

优先检索已授权且未被冲突阻断的知识。排序和并发策略见 [ADR 0014](decisions/0014-knowledge-hub.md)。

## M2-01 批量提取与资料导入

[ADR 0015](decisions/0015-intake.md) 描述外部文件解析、任务顺序、结算和批次审核。

## M2-02 模型策略

多凭证、路由与单次或批量预留见 [ADR 0017](decisions/0017-model-policy.md)。

## 机器人管理首批

[ADR 0018](decisions/0018-bots.md) 说明实例、主绑定、任务授权和机器人额度。

## 机器人管理第二批

[ADR 0019](decisions/0019-bot-operations.md) 记录授权校验、只读事件、去重及模板边界。

## M3-01 GitHub 公开试点

[ADR 0020](decisions/0020-github.md) 区分公开代码、安装授权、异步事件和只读 Issue 同步。
