# 机器人管理第二批 · 事件与授权

升级前暂停新任务、停止 API 与 Worker、备份数据库及原主密钥。执行 `pnpm db:migrate` 至 0011，同步升级三个应用。进入「机器人管理」。旧版本和新建机器人默认未订阅事件，既有手动问答和问题分析不受事件过滤影响。

## 本地验证

1. 选择已绑定仓库的实例，在「配置管理 → 触发规则」勾选 Issue 新建，允许标签填 bug，排除标签填 skip，标题关键词填库存。确认问题分析权限已开启，点击「保存配置」。
2. 打开「事件模拟」，选择仓库和 Issue 新建，输入标题「支付超时后库存未释放」。先用 bug,skip 测试排除，再改成 bug 测试命中。每组条件都要满足，允许标签和关键词各自命中任一项即可。关键词按标题子串匹配，标签忽略大小写。目标分支只针对 PR，采用精确匹配。
3. 模拟默认用当前已保存版本。可输入较早的配置版本，仓库须同时存在于当前绑定和该历史版本中。模拟仅回放规则，不读取历史代码或事件正文，不产生模型费用、不发布，也不生成正式知识。拟回复是占位文案，需另外开启评论或标签意向才会展示。
4. 「运行监控」每十秒刷新，可暂停刷新和按来源筛选。分别展示最近 80 条事件和 80 条问答或分析轮次。预览和真实执行分开显示，事件命中不代表已分析、已审批或已写回。
5. 「模板与迁移」使用当前表单，可保存空间模板、预览、移除或导出 JSON。导入文件上限 64 KiB，送本机 API 校验，预览差异后只应用到新草稿。草稿停用，模式为观察，仓库、名称、模型和预算需重新配置。远程、评论、标签权限关闭。自定义文字仍需人工检查，勿写入秘密或私人资料。

## GitHub App 接入准备

本地模拟无需 GitHub。真实验证需要自有 GitHub App 和可公开访问的同源 HTTPS 部署，在 GitHub 中设置以下地址。将 merowl.example 替换为实际站点，随附 Nginx 访问日志仅保留时间、方法、路径与响应信息。外层代理也不得修改 Webhook 原始字节或记录授权码和正文，部署时检查错误日志与链路追踪的脱敏配置。

| 设置 | 示例 |
| --- | --- |
| Callback URL | `https://merowl.example/api/v1/github/callback` |
| Webhook URL | `https://merowl.example/api/v1/github/webhook` |
| 事件 | Issues、Issue comment、Pull request，按实际需要订阅 |
| 仓库权限 | 从 Metadata 读取及所订阅事件需要的只读权限开始 |

在 API 进程配置下表的环境变量。Compose 需要额外挂载只读密钥文件并传入变量。客户端密钥和 Webhook 密钥应独立，最少 16 字符。请勿发到聊天中、写入仓库或前端配置。未配置时不会自动向 GitHub 发请求。

| 环境变量 | 内容 |
| --- | --- |
| MEROWL_ORIGIN | 当前后台完整 HTTPS 来源 |
| MEROWL_GITHUB_APP_ID | 数字 App ID |
| MEROWL_GITHUB_APP_SLUG | 安装链接中的应用短名 |
| MEROWL_GITHUB_CLIENT_ID | GitHub App 的 Client ID |
| MEROWL_GITHUB_CLIENT_SECRET_FILE | Client secret 的绝对文件路径 |
| MEROWL_GITHUB_WEBHOOK_SECRET_FILE | Webhook secret 的另一绝对文件路径 |

1. 先在 GitHub 为测试仓库安装应用。记录安装设置页中的安装 ID。在后台选中机器人、对应本地仓库，输入 owner/repository 和安装 ID。该关联仅表示管理员选择的映射，不断言本地内容与 GitHub 提交一致。
2. 点击「前往 GitHub 授权」。使用有远端仓库管理权限的用户完成授权并返回。需要保留原 Merowl 会话。回调状态十分钟有效且只能使用一次。失败时核对应用 ID、安装范围、组织授权、管理员身份和回调来源。
3. 「GitHub App」显示核验时的安装与权限摘要。仅保留核验结果，不保存用户令牌、刷新令牌或授权码。撤销本地关联不会卸载 GitHub 上的 App，必要时还需在 GitHub 撤销。重新核验请先解除本地关联。
4. 仅验签通过且与安装和仓库标识匹配的事件会参与只读判断。事件入口接受 JSON，受 API 的 256 KiB 上限约束。当前不会自动启动模型或发布回复和标签。普通事件先登记再由 Worker 判断。公开仓库与安装令牌的配置详见 [M3-01 指南](github-pilot.md)。

参考 [GitHub App 用户授权](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app)、[安装与仓库范围](https://docs.github.com/en/rest/apps/installations)、[Webhook 验签](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries)。

[决策说明](decisions/0019-bot-operations.md) · [验证记录](quality/bot-operations.md)
