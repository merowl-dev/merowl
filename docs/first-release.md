# 首次完整源码提交与版本规划

## 当前候选

首批源码基线为 `774c68f`。当前工作分支进入 `0.1.0-alpha.2` 候选阶段，包含真实只读事件、审批、五语言分析评估、按需补查与独立服务器空实例。该标识不是发布标签，不代表已推送或对外发布。

## 初次开源时的提交规划（历史）

每步只选列明范围，用实际差异复核后再提交。代码、迁移与锁文件应保持一致。仓库已有 GPLv3 许可，先确认改为 AGPL-3.0-only 的权利基础；若提交要求每个中间版本均能构建，则将第二至第四步合并为一个原子提交。

| 顺序 | Conventional Commit 草案 | 包含内容 |
| --- | --- | --- |
| 1 | `chore(repo): establish licensing and source hygiene` | 根 LICENSE、第三方声明、依赖许可表、忽略规则、属性、源码检查、协作规范和设计资产原许可 |
| 2 | `feat(core): add workspace services and versioned storage` | 根工程和锁文件、packages、API、Worker、迁移、Web 包清单、初始化工具与部署输入 |
| 3 | `feat(web): add the maintenance console and interactive prototype` | Web 源码、品牌和字体、原型、构建配置及声明校验 |
| 4 | `test(ci): verify repository workflows and release inputs` | 测试、CI、构建和源码检查接线 |
| 5 | `docs: publish bilingual guides and pilot boundaries` | 中英文 README、产品与工程文档、ADR、契约、质量和试点记录 |

## 复核顺序

1. 查看 `git status --short` 和 `git ls-files -co --exclude-standard`。不要漏掉未跟踪的源码、CI、许可证及迁移。不要使用强制添加来绕过忽略规则。
2. 运行 `pnpm check:source`。获授权暂存后用 `node tools/check-source.mjs --staged`、`git diff --cached --check`、`git diff --cached --stat` 和 `git diff --cached` 核对索引。路径与内容检查使用启发式规则，仍需人工检查敏感样例、日志、长字符串和图片元数据。
3. 在干净目录执行 `pnpm install --frozen-lockfile --ignore-scripts` 和 `pnpm check`。按照[开发手册](development.md)使用仅供测试的数据库与 Redis，核对旧凭证升级、撤权、预算和 Webhook 失败路径。容器需另跑 Compose 首装、重启与隔离恢复。
4. 核查[第三方声明](../THIRD_PARTY_NOTICES.md)，确认再分发资产、包内组件与基础镜像许可。公开部署修改版前，在构建环境将 `VITE_MEROWL_SOURCE_URL` 设为可免费下载该实际版本完整对应源码的 HTTPS 地址，登录和后台页面均需实测可达。不要指向缺少本次源码的历史提交，也不要把访问令牌放入链接。
5. 对照[发布规范](quality/release.md)形成候选评审记录，重新确认公开范围。提交、推送、标签与发布是不同动作，分别按授权执行。

## 当前发布门槛

1. alpha.2 只接受内部回环验证。记录自动化指标与真实模型表现，未通过的样例保留为回归集。模型仍可能推断错误，继续人工审批和平台禁写。
2. beta.1 前补齐 PR 关联、站内通知升级、双模型真实验证、迁移恢复演练与针对部分发布的核查机制。试点迁移、域名切流和任何真实发布动作单独确认。
3. RC 前在目标环境做整机重启演练、密钥与数据异机恢复、长期运行和权限复核。基于可下载的对应源码重新构建后再评估对外开放。

## 版本路线

| 版本 | 计划范围 | 进入下一阶段的条件 |
| --- | --- | --- |
| v0.1.0-alpha.1 | 完整源码预览、本地分析、知识库、模型与机器人、公开只读 GitHub 试点 | 干净检出复验、版权和分发清单复核、许可及对应源码入口可访问，标明未验项目 |
| v0.1.0-alpha.2 | 真实 GitHub App 试点 | HTTPS 回调、最小权限安装、令牌刷新、撤权和真实投递验证，继续关闭写入 |
| v0.1.0-beta.1 | Issue 分析、审批与受控写入、关联 PR 审查 | 验证重复事件、请求结果未知和旧版本失效，完成隔离样本评测 |
| v0.1.0-rc.1 | 首版功能冻结 | [首版验收](v0.1-plan.md)、安装、升级、备份与恢复演练完成，阻断问题清零 |
| v0.1.0 | 正式自托管试点 | 人工确认发布记录、可重建制品和对应源码 |

后续平台扩展、多租户及商业化不属于本轮发布承诺。
