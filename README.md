<img src="apps/web/public/logo.svg" alt="" width="72">

# Merowl

[English](README.en.md) · [开发手册](docs/development.md) · [GitHub 试点](docs/github-pilot.md) · [路线图](docs/roadmap.md)

Merowl 是面向仓库维护者的开源 AI 助手。它在固定提交中检索代码，把实现与已确认的业务规则放在一起核对，给出可回查的定位依据、修复建议和测试清单。

**当前为自托管开发预览，当前候选版本为 `0.1.0-alpha.2`。** 已验证本地 Git 与 GitHub 公开仓库只读同步。已验证 GitHub App 安装、单次真实 ping 和公开源码同步。[Issue 中心](docs/issue-center.md)支持分析、草稿和人工审批，已验证真实 Issue 事件触发的同步、自动排查与本地审批。平台写入关闭，不自动回复、打标签、审批或合并 PR。

## 用一次排查了解 Merowl

例如，维护者收到“订单超时后库存没有恢复”的反馈。

1. 选择当时的代码快照，输入触发条件和预期结果。Merowl 检索定义、调用候选和知识条目，先展示材料、模型端点和费用。
2. 确认后，模型提出假设并请求只读检索，再根据新证据生成报告。点击引用可回到对应提交的文件和行号。
3. 如果片段中看不到异步补偿，报告应保留这一疑问。维护者可以纠正结论、补充规则，或导出开发任务包。引用可核验，因果关系仍需人工判断。

## 快速开始

使用 Node.js 22.13+（建议 22 LTS）和 pnpm 10.28.2。在仓库根目录执行：

```sh
pnpm install --frozen-lockfile
```

**只看交互原型**　运行 `pnpm --filter @merowl/web dev`，打开 [模拟后台](http://localhost:5173/prototype.html)。无需数据库或密钥，页面使用模拟数据。启动正式后台前先停止原型服务器。

**运行正式后台**　准备独立的 PostgreSQL 17 数据库、Redis 7 和 Git。按[开发手册](docs/development.md)配置数据库连接、Redis、同源地址和只读挂载。API 与 Worker 需要相同的连接及模型主密钥配置。

```sh
pnpm init:local
psql -v ON_ERROR_STOP=1 -f deploy/001-probe.sql
pnpm db:migrate
pnpm dev
```

另开终端，加载相同环境变量后运行 `pnpm dev:worker`。打开 [正式后台](http://localhost:5173/)，用本机 `.secrets/setup-token` 首次创建管理员。没有默认密码。`init:local` 不会自动创建原生数据库或设置当前终端的环境变量。

没有模型也可建立索引和维护知识。需要推理时再[连接兼容模型](docs/model-quickstart.md)。Compose 配置见[部署说明](docs/development.md)，完整容器演练待完成。

## 功能与边界

| 功能 | 当前可用 |
| --- | --- |
| [仓库与代码](docs/code-browser.md) | [本地 Git](docs/local-git.md) 和公开 GitHub 快照，Java、Kotlin、JavaScript、TypeScript、Python 静态解析 |
| [知识中心](docs/project-knowledge.md) | 规则审核、失效复核、混合检索、[文档导入与批量提取](docs/initialization.md) |
| [问题分析](docs/issue-analysis.md) | 两轮排查、代码证据、人工反馈和六文件任务包 |
| [模型与用量](docs/model-policy.md) | 多凭证、仓库和任务绑定、累计预算、费用记录 |
| [机器人管理](docs/bot-guide.md) | 观察模式、提示词版本、[事件模拟、模板和运行监控](docs/bot-operations.md) |

仓库首次只读取文件清单，保存源码需要另行确认。请在授权模型调用前核对端点、选段和费用。不要把密钥、个人资料或未获授权的代码放进问题、提示词及导出包。

## 开发与许可

```sh
pnpm check:source
pnpm check
```

数据库与队列测试只能使用[隔离测试库](docs/development.md)。另见[协作规范](AGENTS.md)、[架构](docs/architecture.md)、[测试与发布](docs/quality/README.md)和[首版计划](docs/first-release.md)。

本版本的 Merowl 自有代码采用 [GNU AGPL v3.0 only](LICENSE)（`AGPL-3.0-only`）。第三方组件保留各自许可，见[第三方声明](THIRD_PARTY_NOTICES.md)。向网络用户提供修改版时请核对第 13 条，并为运行版本提供对应源码。构建前设置 `VITE_MEROWL_SOURCE_URL` 可显示源码入口。
