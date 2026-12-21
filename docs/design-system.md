# Merowl 界面设计基线

**结论**　生产界面统一采用鉴枢的基础资产、Vue 组件与玻璃外壳，保留 Merowl 自有标识和紫色品牌强调。默认入口提供重新设计的初始化和登录页，`/?health` 同步使用同一视觉体系。登录后使用鉴枢侧栏、顶栏、菜单、主题与弹窗，真实导航只展示可用功能。独立的[工程专题 08 交互原型](ui-prototype.md)仅提供业务页面演示，不属于生产入口。

## 资产来源

鉴枢 AuthNexus Design v0.1.0，源仓库 yimolab/authnexus-design，基准提交 695bc6b。采用本地源码副本，避免运行时依赖其他仓库。CSS、主题切换、图标与通知组件使用上游 [MIT 许可](../apps/web/src/design/LICENSE)。Albert Sans 和 IBM Plex Mono 字体附带各自的 OFL 文本。Merowl 猫头鹰及网站图标来自本项目原品牌包。

生产入口引入顺序为字体、令牌、品牌层、基础样式、组件、动效，外壳样式仅在 `ConsoleShell.vue` 引入；不再引入 `prototype/*.css`。Vue 资产组件复制到 `design/vue/ui` 与 `design/vue/overlay`，按上游源码契约使用。图标表补充 `circle` 类型约束，ModalShell、SelectMenu、UserAvatar 补充严格索引下的空值检查，行为不变。主题切换沿用鉴枢的首屏主题键和按钮原点，通知挂载到独立容器。新组件先核对上游契约与行为文档。

## 视觉与操作

| 场景 | 规则 |
| --- | --- |
| 外壳 | 使用鉴枢 `.anx-shell` 玻璃外壳：侧栏 `.anx-shell__side`、顶栏 `.anx-topbar` 与内容区 `.anx-shell__body`。侧栏选中背景由滑动指示层承担，切换页面时从旧菜单平移到新菜单；窄屏侧栏由 scrim 抽屉展开，Esc 关闭并恢复焦点 |
| 品牌与主按钮 | 保留 Merowl 紫色品牌令牌：浅底 `--acid` #4927AC、`--on-acid` 白字；深底 `--acid` #BAA9FF、`--on-acid` #21193A。主按钮按鉴枢规则使用墨黑 `.anx-btn--primary`，紫色用于焦点环、选中态、开关、进度、强调标签与 `.anx-btn--acid` |
| 语义状态 | 成功、警告、错误使用鉴枢语义令牌并附文字图标，不只用颜色传达结论；破坏性操作使用 `danger` / `danger-quiet`，确认框使用 `confirmDialog` 且 `tone: 'danger'` |
| 表单与选择 | 文本输入、文本域、复选框与开关使用 `.anx-field`、`.anx-checkline`、`.anx-switch`；选择项使用 `SegmentedControl`、`SelectMenu` 或带 `aria-pressed` 的按钮组；禁用原生 `<select>` |
| 面板与列表 | 使用 `PanelBlock`、`.anx-panel`、`.anx-table`、`Badge`、`AlertBox`、`EmptyState`、`StatCard`、`TabBar` 与 `KvList`；`<details>` 仅用于非浮层折叠说明，并保持令牌化样式 |
| 弹层与动效 | 浮层按鉴枢规则 Teleport 到 `body`、固定定位并使用层级表；过渡使用 `--t` 与 `--ease`，遵循减少动效设置 |
| 登录与检查页 | 登录、初始化和启动不可用页使用紫色径向背景与双栏玻璃卡片，不显示顶部导航栏，900px 以下收起介绍区为单列；`/?health` 使用相同的 `PageHead` 与 `PanelBlock` 结构 |
| 研发上下文 | 参考 GitHub 的仓库路径、Issue 编号、PR 提交及差异导航。报告中可回到具体证据，明确谁能看到、是否会写回 |

## 首批页面草案

1. 初始化与接入：显示部署检查、本地挂载来源、提交号与排除项。平台和模型可跳过。
2. 任务预览：首屏展示目标版本、数据去向、费用区间及是否写回，允许缩小范围或取消。
3. 分析报告：先给定位等级与未解决问题，再展示依据、反证、验证步骤、反馈和导出。历史模拟应有持续可见的标记。

验收时检查明暗、窄屏、键盘焦点、断连与恢复、减少动效和第三方声明。升级时核对上游版本、品牌覆盖、类型补丁与源契约，禁止整包覆盖本地品牌层。
