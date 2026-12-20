# Third-party notices · 第三方许可声明

Merowl's own code in this revision uses [AGPL-3.0-only](LICENSE). Third-party works retain their own terms. This file identifies copied assets and records the scope of the dependency review. It does not replace upstream licenses.

## 仓库内的第三方资产

| 资产 | 来源 | 许可与处理 |
| --- | --- | --- |
| [界面样式、组件、图标和主题](apps/web/src/design/) | [YimoLab / AuthNexus Design](https://github.com/yimolab/authnexus-design/tree/695bc6b)，基准 695bc6b | [MIT](apps/web/src/design/LICENSE)，Copyright (c) 2026 YimoLab。品牌层、图标类型和弹窗焦点适配见[设计记录](docs/design-system.md) |
| [Albert Sans](https://github.com/usted/Albert-Sans) | 上述项目随附的 Google Fonts Latin 和 Latin Extended 子集 | [SIL OFL 1.1](apps/web/src/design/fonts/OFL-AlbertSans.txt)，Copyright 2021 The Albert Sans Project Authors |
| [IBM Plex Mono](https://github.com/IBM/plex) | 同一上游的 500 与 600 字重子集 | [SIL OFL 1.1](apps/web/src/design/fonts/OFL-IBMPlexMono.txt)，Copyright © 2017 IBM Corp.，保留字体名 Plex |

六个 WOFF2 字体文件保持上游字节内容，CSS 和两份 OFL 文本已整理行尾空白，许可文字未改变。Merowl 品牌图形沿用本项目品牌包，见[设计基线](docs/design-system.md)。本次依赖核对不构成商标授权或对品牌独占性的承诺。

## 软件依赖

[锁定依赖清单](docs/dependency-licenses.csv) 逐个列出 280 个名称和版本组合。清单同时覆盖运行时、构建、测试及可选平台包，并不表示每一项都随前端或容器分发。清单中的包级元数据不能替代对嵌入组件和最终制品的复核。

| 组件 | 上游与声明 | 处理 |
| --- | --- | --- |
| Vue 及运行时组件 | [Vue](https://github.com/vuejs/core)，MIT | 正式 Web 与独立原型保留 MIT 原文 |
| PDF 解析与 Worker | [PDF.js](https://github.com/mozilla/pdf.js)，Apache-2.0 | 正式 Web 附主许可及发行包内 CMap、ICC、字体和解码器声明 |
| 压缩与 DOCX 文本读取 | [fflate](https://github.com/101arrowz/fflate)，MIT | 正式 Web 保留 MIT 原文 |
| 静态分析 | [web-tree-sitter](https://github.com/tree-sitter/tree-sitter)，MIT；[tree-sitter-wasms](https://github.com/Gregoor/tree-sitter-wasms)，Unlicense | 锁文件引用外部依赖，未将 WASM 文件检入源码。分发容器前须按实际语法包与构建版本复核各语言解析器许可 |
| 其余服务端和工具链 | [依赖清单](docs/dependency-licenses.csv) 与 [pnpm 锁文件](pnpm-lock.yaml) | 保留原包中自带的授权、版权和 NOTICE。没有附许可文件的包需追查上游 |

正式 Web 的许可文件在构建目录 `apps/web/dist/licenses/`。独立原型在 HTML 的 `template#licenses` 中附带使用的许可。构建时从对应包和源码读取许可，`pnpm check` 核对正文。容器基础镜像、系统包、模型权重和部署者外接的模型服务另行审查。源码不包含 Qwen 权重、开发者的数据库或模型密钥。

## 核查记录

- 根 LICENSE 与 [SPDX 许可文本](https://github.com/spdx/license-list-data/blob/main/text/AGPL-3.0-only.txt) 逐字节一致，SHA-256 为 `d8a6cc31abc16b6748c7a21f21611f5a1ec33f67d22ca23d7da1c19b95496bee`。
- 工作区 8 个子包与根包均声明 AGPL-3.0-only。历史提交 ed9a522 使用 GPLv3。本次变更仅说明当前候选版本的许可，保留历史记录。发布前须由维护者确认相关版权与变更授权。
- 25 个直接依赖与开发依赖名称，锁定 280 个包版本。203 个从本地 pnpm 安装索引核对，另 77 个平台包通过 npm 对应版本元数据核对，完整性字段与锁文件一致。
- 按包版本统计为 MIT 251、Apache-2.0 10、ISC 8、BSD-3-Clause 7、0BSD 2、BSD-2-Clause 1、Unlicense 1。已安装包中 9 个未在包根目录发现常规命名的许可或声明文本，清单内相应字段为空。未本地安装的 77 个版本仅核对元数据。
- 每次变更依赖或打包方式后重新核对声明。对外提供运行实例或制品前，按[首版计划](docs/first-release.md)核对对应源码、实际分发范围和额外通知。
