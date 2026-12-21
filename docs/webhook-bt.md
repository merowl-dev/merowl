# 宝塔 Nginx 与 Webhook 接收

适用于独立子域名、宿主机 Nginx 和同一主机上的 SSH 服务。不要把本配置覆盖到现有业务站。容器内的 127.0.0.1 与宿主机不同，不能直接套用。

服务器直收（推荐）不依赖本机在线；SSH 反向隧道保留给尚未迁移的本地隔离试点。两种方案共用同一个 GitHub App 回调路径，切换前先停掉另一侧接收者，不要让两边同时处理投递。

## 1. DNS 和 HTTPS

Cloudflare → 对应区域 → DNS → 记录。新增或核对 A 记录，名称填子域名前缀，IPv4 填公网服务器地址，初次调试选仅 DNS。检查同名 AAAA 是否指向可用服务器。仅 DNS 会公开源站地址。服务器及安全组允许 443，HTTP 验证证书时还需 80。仅限管理来源访问 SSH，不开放 18321、3000、5173。

宝塔 → 网站 → 添加站点，使用完整子域名，纯静态，不创建数据库或 FTP。设置 → SSL → Let's Encrypt，选该域名并申请部署。确保浏览器证书有效，路径返回 404 属于预期。后续如开 Cloudflare 代理，源站保持有效 TLS，使用完全（严格）并核对回调路径没有人机挑战或缓存。

## 2. 服务器直收（推荐）

先按[用户级部署](deploy-user.md)完成 `~/merowl-prod` 安装并确认 `merowl@{postgres,redis,api,worker,web}` 正常。在服务器准备 GitHub App 配置，API 与 Worker 由同一份 `data/` 读取：

```bash
cd ~/merowl-prod
install -d -m 700 data/github
# 从模板生成 app.env，编辑替换其中的 app id、slug、client id 与仓库映射占位值
install -m 600 current/deploy/github.env.example data/github/app.env
# 以下文件内容从 GitHub App 设置页获取，不要经过聊天或仓库
install -m 600 /path/to/client-secret data/github/client-secret
install -m 600 /path/to/webhook-secret data/github/webhook-secret
install -m 600 /path/to/private-key.pem data/github/private-key.pem
# 修改配置前先排空任务，再重启加载配置
systemctl --user restart merowl@api merowl@worker
```

`service.sh` 会导出 `MEROWL_GITHUB_WEBHOOK_SECRET_FILE` 等密钥文件路径，请确保 `webhook-secret` 内容与 GitHub App 中填写的 Webhook secret 一致；`MEROWL_GITHUB_ALLOW_ISSUE_WRITES` 固定关闭；`MEROWL_GITHUB_AUTO_ANALYZE` 默认 0，只在本地模型预算和机器人规则就绪后显式设为 1。文件权限或配置格式不符时服务会拒绝启动，可用 `systemctl --user status merowl@api` 与 `journalctl --user -u merowl@api -n 50` 核对原因（不要输出密钥）。

网站 → 设置 → 配置文件。在该站点监听 443 的 server 块里加入 [直收配置片段](../deploy/webhook-bt-direct.conf)。保留证书和 ACME 验证配置。已有 `location /` 或旧隧道片段则替换该段，勿重复。关闭多余 PHP、伪静态、静态资源正则和全站代理。保存前测试配置，确认通过再重载。

随后在 GitHub App 设置中核对 Payload URL 为 `https://<子域名>/api/v1/github/webhook`，Content type 为 JSON，Webhook secret 与服务器 `data/github/webhook-secret` 一致，订阅 Issues。Recent Deliveries 中对已有 ping 事件 Redeliver，预期返回 204；再创建或使用获准测试工单验证事件规则。`ss -H -lnt` 应只看到 127.0.0.1 上的 15488、16388、18080、18081，不应存在 18321 隧道监听。直收入口仅暴露精确 Webhook 路径，不开放管理后台。

## 3. 旧方案：Windows 本地试点与 SSH 反向隧道

以下仅用于尚未把数据与回调迁到服务器的本地隔离试点，依赖本机与终端持续在线。正式部署请使用上一节直收方案。GitHub App 的 Payload URL、JSON 类型、匹配的 Webhook secret、Issues 只读权限与事件订阅与直收模式相同，参见第 2 节。

### 3.1 本机入口

API 和专用入口需要指向同一份 `MEROWL_GITHUB_WEBHOOK_SECRET_FILE` 绝对路径，密钥与 GitHub App 中一致。在仓库根目录运行 `node tools/webhook-gate.mjs --persistent`（默认省略参数时 30 分钟退出），仅允许本机回环访问。若试点已启动入口，跳过此命令。

服务器 SSH 服务需允许远程端口转发，GatewayPorts 保持 no。建议专用普通账号并限制 PermitListen 为 127.0.0.1:18321。Windows PowerShell 运行以下命令，替换三个占位项，SSH 默认端口为 22。

```powershell
ssh.exe -N -T -p 22 -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -R 127.0.0.1:18321:127.0.0.1:18321 用户名@服务器公网IP
```

首次连接时通过服务器控制台核对主机指纹。使用服务器的 SSH 账号，宝塔面板账号和端口仅用于面板。密码只在本机终端输入。无输出通常表示连接保持中，另开终端验证。若禁用密码登录，使用现有 SSH 私钥的 -i 参数，或用 ssh-keygen -t ed25519 生成独立密钥并仅把公钥交给服务器管理员。不要开启 root 密码登录。

宝塔终端运行 `ss -lnt | grep ':18321'`，只应监听 127.0.0.1。若显示 0.0.0.0 或 [::]，立即 Ctrl+C 关闭隧道，检查 GatewayPorts。无需在面板开放 18321。

### 3.2 隧道入口配置

在宝塔站点配置中改用 [隧道配置片段](../deploy/webhook-bt.conf)，它把精确路径代理到 `http://127.0.0.1:18321`。保存前测试配置再重载。此片段与直收片段二选一，不要同时保留。

## 4. 验证与停用

普通 GET 应为 404。发送无签名空 JSON 检查拒绝路径，将域名换成实际站点。

```powershell
curl.exe -i -H "Content-Type: application/json" --data "{}" https://hooks.example.org/api/v1/github/webhook
```

预期 403。直收模式出现 502 时核对 `merowl@api`、`data/github` 配置和权限；隧道模式出现 502 时核对反向隧道、入口进程与本地 API。TLS 错误先查域名、证书链与 443。403 也可能来自上游防火墙，最后以 GitHub App 实际 ping 得到 204 和服务器接收记录为准。不要对公网转发测试密钥。

调试终止先停用 GitHub App Webhook 或停止转发，再停止对应接收者。隧道模式 Ctrl+C 结束连接；直收模式无需本机终端，但需要停用入口时替换站点配置并重载。迁移或切换期间不要让隧道与直收同时在线。

[Cloudflare DNS](https://developers.cloudflare.com/dns/manage-dns-records/how-to/create-dns-records/) · [OpenSSH 反向转发](https://man.openbsd.org/ssh.1#R) · [GitHub Webhook 指南](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks) · [本地试点迁移](pilot-migration.md)
