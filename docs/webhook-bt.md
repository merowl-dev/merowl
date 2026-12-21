# 宝塔 Nginx 与 Windows 本地试点

适用于独立子域名、宿主机 Nginx 和同一主机上的 SSH 服务。不要把本配置覆盖到现有业务站。容器内的 127.0.0.1 与宿主机不同，不能直接套用。

## 1. DNS 和 HTTPS

Cloudflare → 对应区域 → DNS → 记录。新增或核对 A 记录，名称填子域名前缀，IPv4 填公网服务器地址，初次调试选仅 DNS。检查同名 AAAA 是否指向可用服务器。仅 DNS 会公开源站地址。服务器及安全组允许 443，HTTP 验证证书时还需 80。仅限管理来源访问 SSH，不开放 18321、3000、5173。

宝塔 → 网站 → 添加站点，使用完整子域名，纯静态，不创建数据库或 FTP。设置 → SSL → Let's Encrypt，选该域名并申请部署。确保浏览器证书有效，路径返回 404 属于预期。后续如开 Cloudflare 代理，源站保持有效 TLS，使用完全（严格）并核对回调路径没有人机挑战或缓存。

## 2. 接收路径

网站 → 设置 → 配置文件。在该站点监听 443 的 server 块里加入 [配置片段](../deploy/webhook-bt.conf)。保留证书和 ACME 验证配置。已有 location / 则替换该段，勿重复。关闭多余 PHP、伪静态、静态资源正则和全站代理。保存前测试配置，确认通过再重载。

## 3. 连接本机

API 和专用入口需要指向同一份 MEROWL_GITHUB_WEBHOOK_SECRET_FILE 绝对路径，密钥与 GitHub App 中一致。新部署在仓库根目录运行 `node tools/webhook-gate.mjs --persistent`，默认省略参数时 30 分钟退出。仅允许本机回环访问。若试点已启动入口，跳过此命令。

服务器 SSH 服务需允许远程端口转发，GatewayPorts 保持 no。建议专用普通账号并限制 PermitListen 为 127.0.0.1:18321。Windows PowerShell 运行以下命令，替换三个占位项，SSH 默认端口为 22。

```powershell
ssh.exe -N -T -p 22 -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -R 127.0.0.1:18321:127.0.0.1:18321 用户名@服务器公网IP
```

首次连接时通过服务器控制台核对主机指纹。使用服务器的 SSH 账号，宝塔面板账号和端口仅用于面板。密码只在本机终端输入。无输出通常表示连接保持中，另开终端验证。若禁用密码登录，使用现有 SSH 私钥的 -i 参数，或用 ssh-keygen -t ed25519 生成独立密钥并仅把公钥交给服务器管理员。不要开启 root 密码登录。

宝塔终端运行 `ss -lnt | grep ':18321'`，只应监听 127.0.0.1。若显示 0.0.0.0 或 [::]，立即 Ctrl+C 关闭隧道，检查 GatewayPorts。无需在面板开放 18321。

## 4. 验证与停用

普通 GET 应为 404。Windows PowerShell 发送无签名空 JSON 检查拒绝路径，将域名换成实际站点。

```powershell
curl.exe -i -H "Content-Type: application/json" --data "{}" https://hooks.example.org/api/v1/github/webhook
```

预期 403。502 通常需核对反向隧道、入口进程与本地 API。TLS 错误先查域名、证书链与 443。403 也可能来自上游防火墙，最后以 GitHub App 实际 ping 得到 204 和本地接收记录为准。不要对公网转发测试密钥。

在 GitHub App 设置中填写完整 HTTPS 回调路径，选择 JSON 并设置相同的独立密钥，确认安装范围和 Issues 只读权限，订阅 Issues。先检查 Recent deliveries，确认 ping 通过，再创建唯一测试 Issue。用户登录回调地址保持原状。事件自动排查另外需要机器人规则与本地模型预算，见 [Issue 中心](issue-center.md)。

调试终止先停用 Webhook，再 Ctrl+C 结束隧道。此连接依赖本机在线和终端存活，不具备无人值守重连能力。正式部署建议在服务器内网运行 API 和验签入口。

[Cloudflare DNS](https://developers.cloudflare.com/dns/manage-dns-records/how-to/create-dns-records/) · [OpenSSH 反向转发](https://man.openbsd.org/ssh.1#R) · [GitHub Webhook 指南](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks)
