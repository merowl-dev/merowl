# Merowl 开发手册

先读[协作规范](../AGENTS.md)和[首个身份切片](decisions/0007-identity-slice.md)。工程使用 Node.js 22.13+、pnpm 10.28.2。所有命令均在仓库根目录运行。首次执行 `pnpm install --frozen-lockfile`。

## 源码检查

在 Git 工作树中运行 `pnpm check:source`，检查当前 Git 可见文件及敏感路径，再执行 `pnpm check`。源码压缩包不包含 Git 元数据，可运行 `pnpm check`。公开部署的源码入口见[发布规划](first-release.md)。

## 三个入口

| 场景 | 开发地址 | 前置条件 |
| --- | --- | --- |
| 真实初始化、登录与空间 | http://localhost:5173/ | PostgreSQL 完成迁移，API 和 Web 已启动 |
| API 存活检查 | http://localhost:5173/?health | 仅需 API 和 Web |
| 模拟原型 | http://localhost:5173/prototype.html | 只运行 `pnpm --filter @merowl/web dev` 即可。独立演示不建立真实会话 |

`pnpm dev` 先构建共享包，随后启动 API 和 Web。Vite 将 /api 转发至 127.0.0.1:3000。更新共享包后重启开发命令或重新运行 `pnpm build:shared`。原型离线导出见[专题 08](ui-prototype.md)。

## 本机 Compose 部署（尚待实际容器环境验收）

```sh
pnpm init:local
docker compose config --quiet
docker compose up -d --build --wait --wait-timeout 150
```

`pnpm init:local` 在本机生成 .env 中的随机数据库密码和 .secrets/setup-token，不会覆盖已有文件。已有 .env 须自行确认含非空 POSTGRES_PASSWORD。两者均禁止提交。Compose 使用命名卷，初始化 PostgreSQL 时采用该密码，已有卷不会因更改 .env 自动改密。

打开 http://127.0.0.1:8080/ ，不要混用 localhost。使用本机编辑器查看 .secrets/setup-token，填入一次性设置凭据。创建管理员及空间后使用用户名或邮箱登录。初始化标记已锁定，不可重复设置。Compose 重新创建容器需要 secret 源文件存在，设置完成可将内容替换为空文件，保留路径。不要通过删除初始化记录重置账号。

本地 compose 仅绑定回环地址。API 的 MEROWL_ORIGIN 必须等于浏览器外部来源（不含末尾斜杠）。默认环回 HTTP 仅供开发。非本机部署需独立配置 HTTPS、受信任代理和密钥托管，禁用 MEROWL_LOCAL_HTTP，先完成安全验收。

## 无容器开发

使用独立 PostgreSQL 17 开发库。开发进程从当前终端读取 PGHOST、PGPORT、PGUSER、PGDATABASE、PGPASSWORD 或 DATABASE_URL，不自动加载 Compose 的 .env。用本机安全方式提供密码。API 与迁移使用相同数据库。

```powershell
pnpm init:local
$env:PGHOST = '127.0.0.1'
$env:PGPORT = '5432'
$env:PGUSER = 'merowl'
$env:PGDATABASE = 'merowl'
$env:MEROWL_SETUP_FILE = (Resolve-Path .secrets/setup-token).Path
$env:MEROWL_ORIGIN = 'http://localhost:5173'
$env:MEROWL_LOCAL_HTTP = '1'
pnpm db:migrate
pnpm dev
```

开发数据库、用户与密码需要事先可用，迁移账号须有建表和迁移元数据权限。MEROWL_SETUP_FILE 为服务端绝对路径。无数据库时首页提示服务未就绪，仍可访问存活检查和模拟原型。

如需队列联调，先在该开发库执行 `psql -v ON_ERROR_STOP=1 -f deploy/001-probe.sql`。为 API 和独立 Worker 终端设置相同的 PG 连接与 REDIS_HOST、REDIS_PORT、可选 REDIS_PASSWORD。启动 Redis 7 后另开终端执行 `pnpm dev:worker`。终端之间不自动继承手动配置，不能把密钥写入 Git。

## M1-03 本地仓库

登录后从「项目仓库」复制空间 ID，按[只读接入指南](local-git.md)授权挂载。已安装的开发实例先重新执行 pnpm install --frozen-lockfile 和 pnpm db:migrate，再重启 API、Worker 与 Web。只看后台不需要挂载私有目录。

## M1-04 代码阅读与证据

升级前先备份数据库并停旧进程。在根目录执行 pnpm install --frozen-lockfile、pnpm db:migrate 后同时启动 API、Web 与 Worker。进入「项目仓库」→「查看代码」→「建立源码索引」。正文将保存在本地数据库，使用前核对授权。[操作与上限](code-browser.md) · [迁移和恢复](decisions/0009-snapshot-browser.md)。

## M1-05 模型与问答

升级前先备份，重新执行 pnpm init:local 补充独立主密钥（已有凭证时务必使用原件），再执行 pnpm db:migrate。旧源码快照请先增量更新以生成模块图。[模型地址、计价、权限和问答操作](model-quickstart.md)。AI 密钥文件必须在 API、Worker 两端一致。默认只支持本机兼容服务，测试及 CI 不需要外部模型账号。

## 工程质量与隔离测试

- `pnpm check` 构建共享包，检查应用和测试类型、原型编译，执行 Vitest、生产构建、入口隔离与四份许可比对。`pnpm test` 单跑单元测试。普通检查不要求真实密钥。
- 真实集成测试需要单独空库。先执行 `pnpm build`，在专用测试终端清除 DATABASE_URL，设置独立 PG 变量，PGDATABASE 必须以 merowl_ 开头且以 test 结尾，例如 merowl_identity_test。测试会迁移并写入数据、临时添加故障约束，只对全新空库执行 `pnpm test:integration`（另需 Git，包含独立本地仓库夹具）。测试库不会自动清除。若设置了 REDIS_HOST，应已有相同配置的 Worker。
- 存活接口只证明 HTTP 正常。数据库连接、队列和 Worker 登记通过管理员诊断查看。模型尚未接入。以下验证以 UUID 的实际落库为准。

## Compose 集成验收

```sh
docker compose exec -T worker node apps/worker/dist/main.js --enqueue
docker compose exec -T db psql -U merowl -d merowl -c "SELECT * FROM probe_receipts ORDER BY created_at DESC LIMIT 5"
docker compose stop worker
docker compose run --rm --no-deps -T worker node apps/worker/dist/main.js --enqueue
docker compose restart redis db
docker compose up -d --wait
docker compose exec -T db psql -U merowl -d merowl -c "SELECT * FROM probe_receipts ORDER BY created_at DESC LIMIT 5"
docker compose down
```

等待消费后检查两条 UUID 各有唯一回执。用例还应覆盖重启后再次发单、首次设置竞争、改密注销与撤权。日志只保留去敏信息。不要移除持久卷。

## 迁移和恢复

`packages/storage/migrations` 是正式迁移输入，设计验证 SQL 不可用于业务库。迁移使用会话级互斥锁与 Drizzle 迁移记录，单独于探针表。升级前停止写入并备份数据库、凭证配置及版本号，先在隔离副本运行迁移及登录检查。迁移失败停止 API，核对迁移记录和事务结果，排除权限或连接问题后重试。不能安全降级时恢复到独立库，验证所有者、会话、审计和旧回执，撤销恢复出的历史会话、重新核对授权后再切换。详细约束见[发布手册](quality/release.md)。

## M1-06 问题分析

先备份并执行迁移 0004，同时升级 API 与 Worker。[操作流程](issue-analysis.md)及[隔离环境验证](quality/m1-06.md)包含本地模型条件、报价和交接包检查。

## M2-01 项目知识库

参见[操作与升级](project-knowledge.md)。身份套件中的 investigations.cjs 同时验证知识确认和版本隔离。

## M2-01 知识来源与继承

停旧服务、备份后迁移至 0008。已有索引需再执行一次增量更新，见[扫描与问答](project-knowledge.md)。

## M2-01 批量提取与资料导入

执行 `pnpm install --frozen-lockfile` 同步 PDF.js、fflate，Web 部署须支持同源 .mjs 模块 Worker。参见[项目初始化](initialization.md)。

## M2-02 模型策略

升级前暂停服务并备份数据库与主密钥。执行 `pnpm db:migrate` 至 0009，统一升级各进程。详见[配置手册](model-policy.md)。

## 机器人管理首批

升级前暂停 API 与消费者并备份。执行 `pnpm db:migrate` 至 0010。参见[使用指南](bot-guide.md)。

## 机器人管理第二批

停旧服务并备份后执行 `pnpm db:migrate` 至 0011。GitHub 配置见[操作手册](bot-operations.md)。

## M3-01 GitHub 公开试点

备份后统一升级至 0012。设置 API 与 Worker 的公开仓库允许清单，参见[配置与验收](github-pilot.md)。

## M3-03 手动 PR 审查首批

停止 API 与 Worker，备份数据库后执行 `pnpm db:migrate` 至 0016，统一升级 API、Worker 与 Web，旧版进程不能与新版混跑。准备已接入 GitHub 的仓库、当前源码索引快照、已同步的 open Issue 和可用模型；使用安装授权同步 PR 前需在 GitHub App 增加 `Pull requests: Read` 并重新核验。参见[操作与限制](pr-review.md) · [首批验收记录](quality/m3-03-first.md) · [ADR 0027](decisions/0027-pr-review.md)。
