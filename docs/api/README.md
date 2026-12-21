# 工程专题 04 · 后台 HTTP 接口规范

[身份与授权](../auth.md) · [OpenAPI 契约](openapi.yaml) · [联调验收](acceptance.md) · [工程总览](../architecture.md)

M1-02 已完成单实例本地验收。M1-03 接入项目、挂载列表、本地索引和解绑，见[操作说明](../local-git.md)。后续接口列出设计边界。适用同源后台，不对外开放个人令牌或 MCP。

## 1. 通用约定

| 项目 | 约定 |
| --- | --- |
| 路径 | 业务前缀 /api/v1，路径小写复数和连字符，探针保持原路径。增加可选字段兼容同一版本；改名、删除、限制已有输入或改变语义需新主版本与迁移说明 |
| 输入 | 路径 ID 为 UUID，JSON 使用 UTF-8 与 lowerCamelCase。拒绝未知字段和客户端提供的权限结论。先规范化账号标识再校验。普通 JSON 建议上限 256 KiB，Webhook 独立限额 |
| 输出 | 成功直接返回资源或集合。创建同步资源返回 201，异步受理 202，查询 200，无内容 204。客户端忽略不识别的新增响应字段 |
| 数据 | 时间为带 Z 的 UTC ISO 8601 字符串。费用为十进制字符串加 currency。用量未知为 null。数据库 bigint 远端编号传字符串 |
| 追踪 | 业务接口服务端生成 UUID，经 X-Request-Id 返回。错误正文 requestId 与其相同，任务关联原请求 ID。身份、报告和导出响应 Cache-Control: no-store。禁止记录 Cookie、设置凭据、口令、模型密钥与请求正文 |
| 认证 | 默认使用同源 HttpOnly 会话。浏览器写操作均须匹配外部 Origin 并提交 X-Merowl-Request: web。生产要求 HTTPS。例外与开发模式见身份设计。平台回调走独立签名入口 |
| 分页 | limit 默认 20，范围 1–100。cursor 为不透明可验证游标，绑定主体、资源、过滤和排序。按 createdAt、id 降序，先授权后分页。返回 items 和 nextCursor，末页为 null。失效或条件不符返回 400 INVALID_CURSOR |
| 并发 | 修改已有策略、正式知识及审批使用强 ETag 与 If-Match，缺失返回 428，过期返回 412。目标 PR 或关联输入已改变返回 409 TARGET_CHANGED。报告版本只追加 |

[OpenAPI 3.1.1](https://spec.openapis.org/oas/v3.1.1.html) 文件约定字段、认证方案和成功状态码，本文补充跨请求状态、共用头部与通用错误。修改接口须同步机器契约和测试，禁止直接返回 ORM 实体。

## 2. M1-02 首次使用

以下路径相对 /api/v1。健康探针沿用 GET /api/health/live，不承担初始化或依赖就绪判断。

| 方法和路径 | 前置条件 | 成功结果 | 主要错误 |
| --- | --- | --- | --- |
| GET /setup/status | 匿名 | 200，仅 initialized | 503 无法判断状态 |
| POST /setup | 部署者，X-Merowl-Setup 一次性凭据 | 201，默认空间 ID，不自动登录 | 403 无效凭据、409 已完成、503 未配置 |
| POST /auth/login | 本地用户名或邮箱和密码 | 200，身份摘要与新 Cookie | 401 统一失败、409 尚未初始化、429 限速 |
| GET /auth/session | 当前会话 | 200，本人身份及绝对期限，不刷新空闲时间 | 401 需要登录 |
| POST /auth/logout | 允许 Cookie 已失效 | 204，清理 Cookie | 503 无法确认撤销 |
| POST /auth/logout-all | 登录并复核当前密码 | 204，撤销全部会话 | 403 复核失败 |
| PUT /auth/password | 登录并复核当前密码 | 204，改密后重新登录 | 403 复核失败、422 新密码不合规 |
| GET /workspaces | 登录 | 200，本人的有效空间列表 | 400 游标无效 |
| GET /workspaces/{workspaceId}/me | workspace.read | 200，角色及界面所需权限提示 | 404 空间不可见 |
| GET /system/diagnostics | system.diagnose | 200，脱敏检查结果 | 403 无实例权、503 无法核验会话 |

```mermaid
sequenceDiagram
    participant W as Web
    participant A as API
    participant P as PostgreSQL
    W->>A: GET /setup/status
    alt 尚未初始化
        W->>A: POST /setup + 一次性凭据
        A->>P: 原子创建管理员、空间、成员、审计和初始化标记
        A-->>W: 201，未建立会话
    end
    W->>A: GET /auth/session
    alt 无有效会话
        W->>A: POST /auth/login
        A-->>W: 200，设置新 Cookie
    end
    W->>A: GET /workspaces
    W->>A: GET /workspaces/{workspaceId}/me
    A-->>W: 当前空间权限提示
```

### 设置请求示例

尖括号表示占位符。浏览器自动携带 Origin。

```http
POST /api/v1/setup HTTP/1.1
Host: merowl.example
Origin: https://merowl.example
X-Merowl-Request: web
X-Merowl-Setup: <一次性部署凭据>
Content-Type: application/json

{"login":"maintainer","password":"<替换为自行生成的本地管理员口令>","workspaceName":"个人工作空间"}
```

首次访问只有一个空间时自动选择，多个空间由用户选择，无有效成员关系时展示无权提示，不能自动补建空间。空间上下文在页面路径中，标签页之间不相互覆盖。

## 3. 后续业务接口目录

W 表示 `/api/v1/workspaces/{workspaceId}`，R 表示 `W/repositories/{repoId}`。真实请求使用完整路径。所有嵌套 ID 必须属于同一条授权链。按用例实施时扩展 OpenAPI。

| 阶段 | 方法和路径 | 所需权限 | 输入与结果 |
| --- | --- | --- | --- |
| M1 | GET / POST W/projects | project.read / project.manage | 当前返回全部空间项目，创建提交 name，返回 201 |
| M1 | GET W/repositories | project.read | 当前空间的项目、授权标识和接入清单，首期不分页 |
| M1 | POST W/repositories | repository.connect | projectId、mountKey、ref，要求 Idempotency-Key。202 返回 repoId、接入任务 ID，拒绝任意主机路径 |
| M1 | GET R | project.read + 源访问 | 状态、固定提交、排除提示。待接入的诊断只对接入者或管理员可见 |
| M1 | DELETE R | repository.connect + 管理范围 | If-Match，立即撤权，204，清除当前清单，保留脱敏审计，不删除挂载原件 |
| M1 | POST R/analyses/estimate | analysis.run 或 knowledge.ask | 版本、问题、任务类型、配置选择。返回 estimateId、期限、数据去向、费用区间、审批要求。估价不调用付费模型 |
| M1 | POST R/analyses | 同上 | 估价引用、输入摘要和版本。202 返回任务。未获预算批准保持 pending，客户端布尔值无授权效力 |
| M1 | GET R/tasks、GET R/tasks/{taskId} | report.read + 任务可见范围 | 已实现接入任务单条查询；通用列表、分析用量及报告后置 |
| M1 | POST R/tasks/{taskId}/cancel | 发起者仍有原触发权限或 bot.configure | 请求取消，202。不得覆盖已完成结果 |
| M1 | GET R/reports/{reportId} | report.read | 报告版本、证据、待验证项及允许操作，正文与引用逐项过滤 |
| M2 | POST R/tasks/{taskId}/approve-budget | budget.manage | If-Match 绑定估价版本，202。重核预算后排队，不能突破硬上限 |
| M2 | POST R/reports/{reportId}/feedback | report.feedback | rating 为 correct、partial 或 incorrect，可附纠正，201。评价不提升定位等级 |
| M2 | POST R/reports/{reportId}/confirm | report.confirm | 核实依据与确认说明，生成新版本，201。模拟不能形成正式确认 |
| M2 | POST R/reports/{reportId}/exports | report.export | 201 返回 exportId 与 expiresAt，下载时重验授权 |
| M2 | GET R/exports/{exportId} | report.export + 导出范围 | 200 返回 ZIP。有权但已过期返回 410 |
| M2 | GET / PUT R/policy | bot.configure | 读取生效配置和 ETag。更新携带 If-Match，生成新版本，200 |
| M2 | POST R/knowledge/{entryId}/confirm | knowledge.confirm | If-Match、确认内容及适用条件，201 返回新版本 |
| M3 | GET R/actions/{actionId} | report.read + 动作可见范围 | 200，动作、目标提交、状态与 ETag |
| M3 | POST R/actions/{actionId}/approve | action.approve + 平台授权 | If-Match、目标修订。202 只表示登记发送意图，执行前再次校验 |
| M3 | POST /api/v1/webhooks/github | 独立签名入口 | 对原始字节验签并核实安装及仓库。受理或已登记重投返回 202，不支持事件返回 204。无效签名返回 403，不登记任务 |

接入中的仓库仅允许发起人或管理员查看其脱敏接入任务，不能据此取得代码。模型管理、通知、调试及完整知识编辑协议随对应模块补充。

### M1-04 仓库快照接口

以下 S 为 R/snapshots/{snapshotId}。所有接口要求有效源授权和空间 owner 或 admin。只读查询使用 POST 是为避免将搜索词和证据范围放入访问日志，不产生持久化写入。

| 方法与路径 | 行为 |
| --- | --- |
| POST R/indexes | 显式 includeSource=true、ref、Idempotency-Key，成功返回 202。相同键复用任务，不同参数或已有其他运行任务返回 409 |
| GET R/snapshots | 当前生效版本及历史快照、提交号、构建统计 |
| GET S/tree | 文件 ID、路径、语言、Git blob、状态 |
| POST S/search | path、symbol、call、text 四种检索，返回前 100 项及 truncated |
| GET S/files/{fileId} | 原文与结构化符号；清单或跳过项的 content 为 null |
| POST S/files/{fileId}/evidence | 校验文件和 1 基行区间，输出引用、摘录和摘要。无内容或超限 422 |

详细字段以 [OpenAPI](openapi.yaml) 为准。所有接口均返回 no-store，撤权或父子归属不匹配时不返回正文。

### M1-04 与 M1-05 模块图、模型和代码问答

W 与 S 分别代表工作空间及其仓库的固定快照。仅空间管理员或所有者可管理模型并使用已获授权的源码。问答对当前发起人可见。以下为初版专用端点，不等同于规划的通用任务接口。

| 接口 | 约定 |
| --- | --- |
| GET S/graph | 文件夹模块与导入、调用候选；旧快照返回空图值，需要手动更新 |
| GET、POST W/models | 列出允许的地址和配置，或新增一份配置。密钥字段只写，重复地址与模型组合 409 |
| POST W/models/discover | 检查允许列表后调用模型列表，不发送代码 |
| PATCH、DELETE W/models/{modelId} | 启停、带 previousBudget 校验调整预算或移除配置。已有用量和预留不可抹除 |
| POST S/questions/estimate | 检索和预览报价，材料不足返回 422 NO_EVIDENCE。不会发起推理 |
| POST S/questions/{id}/confirm | 使用 Idempotency-Key 并提交 confirmed=true，202 返回 ID 和 Location。并发超额 429，过期或禁用 409 |
| GET S/questions、GET S/questions/{id} | 最近十条已确认问题或一条报价与回答。preview → queued → sending → done / failed / unknown；unknown 需人工核账 |

## 4. 幂等、报价和异步恢复

具体状态机与等待原因参见[异步任务设计](../async-events.md)。费用批准与预留按[模型服务设计](../ai-runtime.md)执行。队列和模型使用的[内部契约](../runtime/contracts.json)不作为前端响应，后台只接收经过可见范围过滤的投影。

- 接入、分析、取消、预算批准、反馈、确认、导出及审批等业务 POST 须带 Idempotency-Key，客户端生成 UUID。估价、初始化、登录、退出和改密不使用该键。平台回调使用安装和投递 ID。登录超时先查会话，设置超时先查初始化状态。
- 键的范围包括有效主体、空间、仓库（如果已有）、方法和目标。服务端为规范化业务输入计算摘要，不包含 Cookie、凭据和追踪 ID。首次原子登记业务资源与去重结果。重新授权后，同键同摘要返回首次资源标识及状态码；同键异摘要返回 409 IDEMPOTENCY_CONFLICT。处理中无法获取结果则返回 409 REQUEST_IN_PROGRESS 与 Retry-After。
- 网络重试沿用原键，显式重跑换新键。授权检查先于结果重放，禁止重放绕过撤权。已受理的重复请求不重新计费或执行原命令。新请求才核对有效报价与前置版本。建议去重记录至少保留 24 小时，过期后先查资源，不推断未执行。
- 报价绑定操作者、仓库、固定提交、输入摘要、模式、策略、模型与价格版本，建议有效期 10 分钟。过期或输入变化返回 409 ESTIMATE_STALE。批准不代替额度预留。只有金额硬限制且无法估价时暂停付费任务。
- 异步接入与分析用 Location 指向任务，审批指向动作。轮询遵守 Retry-After，终态停止。任务状态为 pending、queued、running、succeeded、partial、failed、cancelled。查询失败任务本身仍返回 200，执行错误放入 failure。任务完成不代表平台动作成功。

```json
{
  "taskId": "30000000-0000-4000-8000-000000000003",
  "status": "queued",
  "stage": "collectEvidence",
  "reportId": null,
  "failure": null
}
```

## 5. 错误与恢复

采用 [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457.html) 的 application/problem+json。正文 status 与 HTTP 一致。code 稳定，title 和 detail 可本地化。字段错误只给字段名与原因，禁止回显原始值。前端按 code 分支。

```json
{
  "type": "/problems/validation-failed",
  "title": "输入未通过校验",
  "status": 422,
  "code": "VALIDATION_FAILED",
  "requestId": "40000000-0000-4000-8000-000000000004",
  "errors": [{"field":"workspaceName","reason":"required"}]
}
```

| HTTP | 稳定错误码 | 客户端行为 |
| --- | --- | --- |
| 400 / 413 / 415 | MALFORMED_REQUEST、INVALID_CURSOR / BODY_TOO_LARGE / UNSUPPORTED_MEDIA_TYPE | 修正请求、重新分页、缩减正文或使用 JSON |
| 401 | INVALID_CREDENTIALS、SESSION_REQUIRED | 登录统一失败提示或清空本地私有缓存并登录 |
| 403 | ORIGIN_REJECTED、SETUP_DENIED、REAUTH_FAILED、FORBIDDEN、POLICY_DENIED | 停止自动重试，核对来源、凭据、授权与配置 |
| 404 | NOT_FOUND | 资源不存在或不可见时采用相同响应 |
| 409 | SETUP_REQUIRED、SETUP_COMPLETED、ESTIMATE_STALE、TARGET_CHANGED、IDEMPOTENCY_CONFLICT、REQUEST_IN_PROGRESS | 重查状态、重新估价或获取新版本。处理中按指定间隔查询 |
| 410 / 412 / 428 | EXPORT_EXPIRED / VERSION_MISMATCH / PRECONDITION_REQUIRED | 重建导出或重新获取资源和版本 |
| 422 | VALIDATION_FAILED | 按字段纠正，不记录原始输入 |
| 429 | RATE_LIMITED、BUDGET_EXHAUSTED | 限速按 Retry-After 秒数等待。额度不足联系管理员，禁止循环重试 |
| 500 / 503 | INTERNAL_ERROR / DEPENDENCY_UNAVAILABLE、SETUP_UNAVAILABLE | 显示请求 ID。依赖恢复后检查原状态，禁止输出堆栈和数据库错误 |

## 快照问题分析

固定快照下的 `analyses` 支持本人历史、`estimate` 预览、`{id}` 详情、`confirm` 分轮确认、`feedback` 版本复核及 `export` 导出 ZIP。仅限所有者或管理员，按[接口约定](openapi.yaml)传递幂等键和版本。见[分析手册](../issue-analysis.md)。

## M2-01 项目知识库

快照下 GET knowledge 返回共享知识与本人提问。POST knowledge 支持 confirm、edit、retire 和 dismiss。问题预览 useKnowledge 默认 false。见[操作指南](../project-knowledge.md)。

## M2-01 知识来源与继承

questions/estimate 新增可选 mode。knowledge 附带已确认规则，extract 需要 fileId，只读所选片段。graph.catalog 返回扫描目录。knowledge 增加 review 操作，按版本复核。见[操作说明](../project-knowledge.md)。

## M2-01 知识中心

固定快照新增 POST knowledge/search，接收 query，返回前 50 条及总数。GET knowledge 包含 conflicts 与 decisions。POST knowledge 增加 resolve，指定有序版本对、选择及依据，过期返回 409。

## M2-01 批量提取与资料导入

固定快照下的 materials 保存文件名和人工确认后的文本，batches 支持估算、列表、详情、版本化控制及原子审核。估算不会授权模型调用。详见 [OpenAPI](openapi.yaml)。

## M2-02 模型策略

空间管理员和所有者可访问 ai/policy、ai/credentials、ai/routes、ai/limits 和 ai/attempts/{id}/reconcile。模型发现及登记均可引用同端点凭证。见 [OpenAPI](openapi.yaml)。

## 机器人管理首批

空间下 GET bots、POST bots、PATCH bots/{id} 和 GET bots/{id}/history。问答和分析估算增加可选 bot 版本引用。平台写入固定关闭。见 [OpenAPI](openapi.yaml)。

## 机器人管理第二批

空间级 bot-templates、bots/{id}/activity、simulate 和 github 见 [OpenAPI](openapi.yaml)。唯一免后台来源头的事件入口为 POST /api/v1/github/webhook，使用原始请求体验签。GET /api/v1/github/callback 仍需浏览器会话和一次性状态。

## M3-01 GitHub 公开试点

新增 workspace 下的 github、github/connect、repositories/{repoId}/github/issues、issues/{number} 与 issues/sync。两类同步命令携带 Idempotency-Key。普通 Webhook 只在持久登记后应答，安装撤权即时生效。见 [OpenAPI](openapi.yaml)。

## M3-02 Issue 中心

仓库级 GET `issues/cases` 返回本人最近 100 份审批记录。POST `issues/cases/{id}` 传 version 与 submit、approve、reject、publish 或 verify。verify 仅限结果未知至少 10 分钟的记录，需传 note，允许来源变更后登记实际结果，不触发远端操作。版本不匹配或状态不允许返回 409。批准与发布是两次独立命令。索引支持 installation，分析报价支持 issue.number 与 issue.updatedAt，见 [OpenAPI](openapi.yaml)。

### 第四批审批分派

GET issues/cases 同时提供 reviewers 和当前用户可见的审批项。submit 可选 reviewer 用户 UUID，省略时自审。assigned 表示当前用户是指定审批人，mine 表示本人报告。非指定用户批准返回 403，无效审批人返回 422。作者可退回后重新提交。没有新增平台写入。
