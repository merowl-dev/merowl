# M3-01 · GitHub 公开只读试点

## 开始前

本阶段支持 GitHub.com 的公开仓库。仅空间管理员或所有者能登记同步。普通本地仓库与 GitHub 来源分开。首次授权仅同步文件清单，读取文本需再确认。未经许可不会推送代码、创建 Issue、发布评论、打标签或发送给模型。

1. 停止 API 和 Worker，核对在途任务并备份。执行 `pnpm db:migrate` 到 0012，统一更新三个应用。
2. 在 API 与 Worker 设置完全相同的 `MEROWL_GITHUB_REPOSITORIES`。下例是单项数组，workspaceId 替换为自己有权限的工作空间 UUID。不要把 GitHub 来源放入 MEROWL_MOUNTS。

```json
[{"workspaceId":"替换为空间 UUID","fullName":"merowl-dev/merowl","remoteId":"1501761619"}]
```

3. 启动 API、Worker 和 Web，准备一个项目。在「GitHub 接入 → 仓库与 Issue」选择项目和分支，点击「接入并读取文件清单」。切换到「项目仓库 → 查看代码」，核对提交，确认建立源码索引。后续使用「增量更新」。已同步文件来自远端提交，工作树的未提交修改不会出现。
4. 在「仓库与 Issue」点击「同步公开 Issue」。页面显示打开与已关闭的问题，排除 PR。可按编号、标题、作者或标签搜索，选择条目查看纯文本正文及原始链接。监控页查看状态、尝试次数、结果数量、剩余额度与错误码。列表刷新只查询本地数据库。
5. 公开同步无须令牌。若需要接收真实事件，继续下方安装流程。不要将公开只读同步成功等同于 GitHub App 已安装。

## 配置 GitHub App

在「GitHub 接入 → App 配置引导」核对地址。为组织安装时请从有管理权限的组织开发者设置注册。选择测试仓库所需的最小权限，先使用 Metadata 与 Issues 读取。订阅 PR 事件时另核对 Pull requests 权限。按[授权指南](bot-operations.md)配置用户授权回调与 JSON Webhook，生产使用可从 GitHub 访问的 HTTPS 地址。本机回环地址无法接收公网投递。用户级实例可直接接收回调，见[服务器直收](webhook-bt.md)与[部署指南](deploy-user.md)；旧 SSH 隧道只用于本地隔离试点。

| 进程 | 环境变量 |
| --- | --- |
| API 与 Worker | MEROWL_GITHUB_REPOSITORIES、MEROWL_GITHUB_APP_ID、MEROWL_GITHUB_CLIENT_ID |
| API | MEROWL_ORIGIN、MEROWL_GITHUB_APP_SLUG、MEROWL_GITHUB_CLIENT_SECRET_FILE、MEROWL_GITHUB_WEBHOOK_SECRET_FILE |
| Worker | MEROWL_GITHUB_PRIVATE_KEY_FILE，指向 App 生成的 RSA 私钥文件 |

所有密钥在对应服务端使用只读文件。用户级部署把配置放在 `data/github/app.env` 与同目录的 600 权限密钥文件，由 `service.sh` 导出上述变量；若使用 Compose，需额外映射环境变量与对应只读文件。不要将凭证写入 Git、聊天、截图或前端。注册后，仅安装到选定测试仓库。在「机器人管理」绑定对应 GitHub 来源，选择「GitHub App」，填写相同 owner/repository 与安装 ID。完成用户授权后，由核验管理员选择「使用安装令牌同步」。不要求管理员复制令牌。

安装令牌可用于 Issue 同步和公开源码索引，指定单一仓库及 issues:read。系统仅在 Worker 内存缓存，提前一分钟按需刷新，401 仅重试一次。授权记录、应用、仓库稳定 ID 或管理员权限不匹配时失败关闭，不自动改为免密同步。也可选择匿名索引。私有仓库尚未支持。[Issue 中心](issue-center.md)说明审批和写入条件。

## 验收与限制

- 签名事件持久化后由 Worker 异步消费。仓库映射一致且命中的 Issue 事件可发起安装授权同步，同一仓库同时只允许一个 Issue 同步任务。安装撤权与暂停即时处理，不等待普通事件。
- 公开 GitHub REST 额度有限。遇 RATE_LIMIT 等待额度恢复，避免反复重试。文件树截断、超大索引或中途失败保留旧快照。源码读取按未缓存对象逐个获取；大仓库请先评估配额与任务窗口。
- Issue 每次最多 10 页、每页 100 项，含 GitHub 返回的 PR 在内。超过上限或翻页失败保留旧列表。暂未导入讨论串、附件、关联 PR 和完整编辑历史。
- 在「项目仓库」解绑会清除相应快照、缓存、Issue、PR 同步/关联/文件、PR 审查历史与同步任务；GitHub App 的远端卸载需另行完成。

## PR 同步与手动审查

[手动 PR 审查](pr-review.md)支持在一个 GitHub 仓库中手动同步 PR、显式关联 Issue、预估并排队生成版本化审查报告，报告只保存在本地，不评论、不批准、不合并。安装授权同步 PR 需在 GitHub App 增加 `Pull requests: Read` 并重新核验仓库授权，PR 令牌与 Issue 令牌按范围隔离；公开同步仍可使用但受匿名 API 额度限制。PR 列表最多 200 条，仅比较最近 10 个打开 PR，每 PR 最多 80 个文件与 3000 字符补丁，关闭/合并 PR 保留上次差异。详见[首批验收记录](quality/m3-03-first.md)与 [ADR 0027](decisions/0027-pr-review.md)。

[设计决策](decisions/0020-github.md) · [试点实测](quality/m3-01.md) · [GitHub 官方安装令牌说明](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app) · [GitHub Issue API](https://docs.github.com/en/rest/issues/issues)
