# M1-03 · 本地 Git 只读接入

[运行环境](development.md) · [授权](auth.md) · [接入设计](decisions/0008-local-git.md) · [接口清单](api/openapi.yaml)

首次接入只建立文件清单。仅限管理员信任的本地普通 Git 仓库。后续可在详情中显式[建立源码索引、检索与回查](code-browser.md)，不调用模型。

## 先选空间，再配置目录

1. 按开发手册完成初始化。进入「项目仓库」复制空间 ID。创建项目无需先接入仓库。
2. 选择一个**专用的挂载父目录**，只放明确允许接入的仓库。举例，若目录是 D:/MerowlRepos，仓库根目录是 D:/MerowlRepos/shop，则挂载标识为 shop。要求根下有真实的 .git 目录。路径不要指向整个个人目录。
3. 让 API 和 Worker 使用相同的 MEROWL_MOUNTS，值为标识到空间 UUID 的 JSON 对象。每个标识只归属一个空间。Worker 额外设置 MEROWL_MOUNT_ROOT。未配置时不公开任何候选挂载。修改配置后两端都要重启。
4. 登录后选择项目和标识，填写 HEAD、分支、标签或提交号，点击「接入并索引」。当前 ref 仅接受 ASCII 字母、数字、点、下划线、短横线和斜杠，示例为 main、release/1.2、v1.0。首次成功显示固定提交号和纳入的普通文件数量。HEAD 在 Worker 执行时解析一次，之后不随分支移动。
5. 如果版本错误，解绑后用正确版本重试。解绑需二次确认，撤销本次绑定并清除全部派生清单、正文和符号。历史任务不能恢复该绑定。应先在界面解绑，再移除挂载声明与目录。

### 原生开发

在已配置 PostgreSQL、Redis 的两个终端分别设置。示例的空间标识须换成页面中实际复制的 UUID。

```powershell
$env:MEROWL_MOUNTS = '{"shop":"替换为空间UUID"}'
$env:MEROWL_MOUNT_ROOT = 'D:/MerowlRepos'
```

在仓库根依次执行 `pnpm db:migrate` 和 `pnpm dev`。第二个终端使用相同数据库、Redis 和挂载配置，执行 `pnpm dev:worker`。Worker 依赖探针表，首次按[开发手册](development.md)初始化。原生部署建议另用只读操作系统账号，不能把 Git 工作区当作应用可写目录。

### Compose

在项目根 .env 追加如下内容，保留已有数据库配置。挂载父目录需已存在，Worker 的 node 账号要有读取权限。Compose 只给 Worker 绑定只读卷，API 只收到标识映射。重建后检查列表再接入。

```dotenv
MEROWL_MOUNTS='{"shop":"替换为空间UUID"}'
MEROWL_MOUNT_ROOT=D:/MerowlRepos
```

```sh
docker compose config --quiet
docker compose up -d --build --wait
```

## 可见性与故障处理

| 状态 | 检查方向 |
| --- | --- |
| 无挂载 | 确认空间 ID、标识和 API 进程环境。不要向浏览器提供磁盘路径 |
| 等待索引 | 确认迁移、Redis、Worker 与 API 共用数据库，检查 Worker 是否运行。任务恢复存在等待时间 |
| MOUNT_UNAVAILABLE | 检查实际目录、权限、仓库是否为普通工作区。链接目录、独立工作树、裸仓库不支持 |
| SOURCE_DENIED | 检查授权范围。禁止越界路径及共享对象目录 |
| GIT_UNAVAILABLE | 在执行器环境安装 Git 并检查可执行路径 |
| INVALID_REF | 核对分支和非空提交历史。Git 读取失败也可能返回这个分类 |
| INDEX_FAILED | 核对读取超时、输出大小和磁盘状态。首批对单条 Git 命令设置 15 秒及 8 MiB 输出上限 |

只枚举指定提交中的普通文件及其对象标识，不跟随子模块、文件链接。忽略常见环境文件、密钥扩展名、依赖和构建目录。排除规则不等于完整的秘密检测。不要挂载不可信或可由外部人员直接修改 .git 元数据的目录。挂载映射变更不能替代正式解绑。
