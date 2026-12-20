# 工程专题 05 · 异步任务与事件

[工程总览](architecture.md) · [模块边界](modules.md) · [内部 API](api/README.md) · [联合验收](runtime/acceptance.md)

目标为进程退出后仍能解释每次任务的状态、费用及对外影响。当前 Worker 仅处理部署探针，本设计不改变探针队列。所有时间、次数为待压测的起始配置。

## 1. 对象及职责

| 对象 | 写入所有者 | 语义与去重依据 |
| --- | --- | --- |
| 平台投递 deliveries | jobs | 安装 ID 与投递 ID；验签后登记。相同对象不同投递号还需比较工作项修订 |
| 工作项及修订 | work | 同一仓库、对象和语义版本唯一。正文或提交实质变化才产生新修订，乱序事件先核对远端当前版本 |
| 任务 tasks | jobs | 用户一次明确的意图。同键同摘要复用已有结果，同键异摘要返回冲突。用户重跑使用新键并记录原任务 |
| 待投递记录 outbox | jobs | 同事务记录任务与调度轮次。队列确认只说明消息已接收，不能代表任务完成 |
| 执行步骤 | jobs | 记录阶段、输入摘要、完成标记、结果引用；重复执行只恢复相同输入且已校验的步骤 |
| 模型尝试 model_calls | inference | 按任务、稳定步骤键和尝试序号记账，队列重投不增加模型尝试 |
| 报告和平台动作 | assessment、delivery | 报告不可变；单个动作按仓库、逻辑位置与目标版本去重，独立审批、发送与对账 |

运行来源 origin 区分 local、live、simulation。行为模式 mode 区分 observe、assist、auto。仅 live 且允许写入的模式有可能登记真实动作。任务取创建时配置与执行时有效权限的交集，任何一边拒绝都停止。试跑、模拟、调试和本地仓库没有平台写入能力。

## 2. 命令、事实与队列

领域事件描述已经发生的事实，队列消息仅用于唤醒。M1 用应用层事务和数据库查询完成模块间协作，不另建事件总线。事件名属于内部契约，不是 Webhook 原名。

| 触发事实 | 处理模块 | 结果与限制 |
| --- | --- | --- |
| repository.connected.v1 | projects → jobs | 固定提交后按快照和索引版本登记 index；接入失败不创建索引 |
| snapshot.indexed.v1 | knowledge → jobs | 完整清单可用后唤醒依赖任务。只有同快照、同版本且仍授权的等待者可用 |
| work.revised.v1 | work → jobs | 手动问题、Issue、PR 生成 analyze、ask 或 review。PR 首轮人工触发，修订使旧写入意图失效 |
| task.approved.v1 | inference → jobs | 复核报价并解除预算等待；若仍缺索引则继续等待 |
| report.created.v1 | assessment → delivery | 同事务保存引用；仅有效完整报告可进入真实动作审批。通知和发布失败不重算报告 |
| feedback.recorded.v1 | assessment → knowledge | 正式纠正形成待确认候选；模拟反馈只进入评测 |
| repository.revoked.v1 | projects → jobs | 递增授权世代，取消关联工作，阻止读取，清理派生内容。不得删除挂载原件 |

上述事实可在同一事务中直接转为新意图。跨事务处理必须持久化唯一输入键或可重新扫描的源记录。现有 outbox 只支持任务投递，不能充当任意事件日志。发布器单独扫描 actions，账务核对器单独扫描 model_calls。高频事件按对象版本合并，保留原始投递审计。Webhook 缺少快照时先落待解析输入，后台解析后再建分析任务，绝不在 HTTP 事务内拉取仓库。

### 队列分工

- merowl-index-v1 执行 connect、index、cleanup。慢索引不占用交互分析的全部执行槽。
- merowl-analysis-v1 执行 analyze、review、ask。入口采用[任务消息契约](runtime/contracts.json)的 TaskWake，正文仅含 taskId。队列名或任务名声明版本，调度轮次用 outbox.id 作为队列作业标识，数据库复核当前轮次及到期时间。
- 消费者以全局任务 ID 回查空间、来源、种类和租约。未知版本、错队列或不合法消息隔离并告警，不执行或无限重投。Redis 不保存源码、提示词、凭证或报告正文。
- M1 建议单 Worker 内区分索引与分析执行槽，每类并发先设 1。M2 再按空间、仓库和服务商分别限流。长时间等待预算、核账、索引时释放执行槽；清理和取消不受模型额度限制。

## 3. 状态机

```mermaid
stateDiagram-v2
    [*] --> pending
    [*] --> queued
    pending --> queued: 前置满足
    pending --> cancelled: 撤权或取消
    pending --> failed: 等待超时
    queued --> running: 成功领取租约
    queued --> cancelled: 取消或输入过期
    queued --> failed: 截止或不可恢复
    running --> queued: 安全重试
    running --> pending: 等待批准或核账
    running --> succeeded
    running --> partial
    running --> failed
    running --> cancelled
```

- pending 必须附等待原因及截止时间。原因可为 index、approval、reconcile。重新排队前复查全部前置条件。暂时无法定价时不调用外部付费模型。
- queued 必须有可恢复的投递依据；running 必须有唯一 lease_id 和 lease_until。离开 running 同事务清空二者。步骤 stage 与状态分开，建议 resolveSource → collectEvidence → infer → verify → persist。
- succeeded 指完成任务约定的交付，合格的“证据不足，需补充信息”也是有效结论。partial 仅在有安全、可复核的部分成果时使用，禁止自动发布。无可用结果为 failed。取消、撤权或已被新修订替代为 cancelled，并记录原因。
- 四个终态不可回到队列。手动重跑生成新任务。核账、清理、平台动作独立收尾，不能将 cancelled 改写为成功。终态与取消竞争时，先成功提交的受条件保护事务生效。
- connect 仅在绑定 pending 且世代匹配时可读授权源。普通任务需要 active。cleanup 只允许受限系统主体针对已撤销的旧世代清理派生数据，无读取源码、模型或外部发布权限。

## 4. 事务与恢复顺序

```mermaid
sequenceDiagram
    participant A as API
    participant D as PostgreSQL
    participant Q as Redis
    participant W as Worker 与转发器
    participant M as 受控模型端口
    A->>D: T1 登记输入、任务、到期投递意图
    D-->>A: 提交成功，API 才可返回 202
    W->>D: 短事务领取到期意图
    W->>Q: 按 outbox ID 投递 taskId
    W->>D: 确认已投递
    Q->>W: 唤醒
    W->>D: T2 核验世代、修订、租约和取消
    W->>D: T3 校验并预留本次模型额度
    W->>M: 提交前写 sent，事务外请求
    W->>D: T4 存模型结果引用与费用状态
    W->>D: T5 复核租约，原子登记报告、引用和终态
```

1. **投递器**按 ready_at、id 分批认领，短事务锁定并设置认领到期时间。网络投递不持库锁。投递成功但 sent_at 未写入可重投同一 outbox ID。确认后队列若丢失，巡检器对长期 queued 且没有有效执行者的记录登记新轮次。旧轮次即使晚到也不能抢跑退避时段。
2. **领取**以数据库时钟判断任务状态、当前调度 ID、就绪时间和世代。条件更新仅允许一个执行者写入新租约。初始租约 60 秒，每 20 秒续租。续租必须携带原 lease_id 且未到期；更新零行后停止后续操作。Worker 重启不得沿用旧租约。
3. **执行**每个可恢复步骤持久化完成标记及产物摘要。调用模型或平台前先记录尝试意图。发生租约过期时，巡检先核查外部请求，再决定重投或等候核账。恢复时复用已落盘且版本匹配的成果，不得仅凭队列重试次数判断已付费步骤。
4. **提交**复核来源世代、输入修订、有效角色、策略、租约与取消标记。事务内以相同顺序锁定仓库、工作项及任务，写报告、引用、动作和终态。任一条件失败则不发布。先写到受控临时区的文件若未被引用，按期限回收。
5. **取消与停机**取消请求先持久化，处理中发出停止信号。关停先停止领单，有限等待并续租，未完成由巡检接管。清理临时内容不清除真实费用。离线期间不声称撤销已发出的外部请求。

## 5. 重试与观测

| 情况 | 处理方式 |
| --- | --- |
| Redis 不可用 | 保留数据库意图，指数退避并加抖动，告警最老积压时间。API 已提交的任务仍可查询 |
| 可恢复读取失败 | 建议每步骤最多 3 次总尝试，退避 2、8 秒并受任务总时限约束。应用统一记录重试，禁止队列再叠加同一层重试 |
| 模型限流、发送未知、凭证失败 | 按[推理状态机](ai-runtime.md)处理。无法确认远端是否接收时禁止自动改走其他模型 |
| 平台写入超时 | sending → unknown，按远端标识和目标版本核对；确认未执行且权限有效才可再次发送，无法确认交人工 |
| 空间撤权、修订过期、重复投递 | 拒绝或取消并留痕，不得通过重试恢复旧权限 |
| 无法恢复的异常 | 保存脱敏原因码与诊断引用；失败清单可见，人工重跑须重新授权并生成新请求键 |

观测排队时长、最老待投递时长、租约过期次数、重复唤醒、各阶段耗时、未核账调用及未知平台动作数。日志用 requestId、taskId、stepKey、callId 或 actionId 关联，避免记录原文。目录见[数据差异与验收](runtime/acceptance.md)。
