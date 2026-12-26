# JR 入口在什么条件下可以单独使用？

2026-12-26 · JR `0d7ec0c`（重排测试 `383c7aa`） · Linux x64（WSL2） · Node 26.8.2、Bun 1.4.4、pnpm 11.9.0 · 调度内核 `6f8563c`。

**先选调用方式，再选交付物。** [CLI](../../../plugins/cli/README.md) 能直接解析参数，也能把命令交给 JR 执行动作。
两条命令输出相同，前者不需要执行器，后者还能按动作声明检查输入。能直接导入的函数不一定是提供方公开的 JR 动作。

## 怎样复核

1. 按[源码准备](../../development/setup.md#从本仓运行)和[独立插件](../../development/setup.md#维护独立插件)恢复新检出。用临时 HOME、JR_HOME，不继承已有安装。
2. 用 `git ls-files '*jr.yaml'` 和 `git ls-files 'plugins/**/package.json'` 分开盘点 JR 和 Node 入口。按[依赖调查](261225-review-project-boundaries.md#如何复核)核对来源。
3. 另建空目录，只放 `plugins/` 和调度子模块。一并复制各插件按锁恢复的依赖和 System One 示例用的 Magpie 开发制品。核对链接真实目标，根项目依赖不移入。
4. 每个包从自己的目录启动 `node --no-global-search-paths`，对可导入的模块按包名和导出键逐项导入，JSON 用 `with: {type:"json"}`。
   用 `node:module` 的 `registerHooks` 检查加载路径。能导入只证明入口存在；再用下表的输入和实际制品检查行为。

## 哪些入口需要进一步核对

**JR 清单**：57 份清单声明 124 个动作、36 个命令。
用 `readProjectDefinition` 计顶层键，按 Project（当时的 `plugins/project/discovery.ts`）的 `listProject` 分种类列举并点查，160 次都返回对应入口。
根项目的作者命令从 10 个减到 8 个，终端的 `build` 和 `publish` 仍由构建插件提供。

另跑 [capabilities](../../testing/entrypoints.md#核对公开声明和示例)，点名 Magpie、Mihomo、System One，共核对 55 个项目、156 个入口的示例形状。
另 4 个是随版 Skill 和 mdpeek 使用方的入口。

对照 `ed9736d`，这 55 个项目少列了 90 项隐式转导，来自 6 份省略 `exports` 的清单。没有删除显式入口。

**静态引用**：将 Declarations 的 `references` 和 Build 的 `imports` 交给项目审阅的 `review`。
57 份清单共 19 条目录外引用，未报告漏声明、未导出路径或内部文件引用。

14 条待核实记录比[上次调查](261225-review-project-boundaries.md)多一条：Delivery 公开的应用启动脚本动态加载安装目录里的 JR，需用目录安装专项实测。

**Node 导出**：38 份插件包清单中 26 份共声明 105 个导出键。185 条链接均在隔离副本内。101 个键可直接加载。其余 4 个要换验证方法：

- Magpie 的 `native` 和 Mihomo 的 `observe.mjs`、`measure.mjs` 由制包生成，在消费项目中核对。
- Delivery 的 `./start` 是应用启动脚本。只在源码中核对文件存在，实际从安装目录启动，不当作普通库导入。

## 换一个调用方

以笔记输入 `"  Notes  "` 对照三条路径：直接导入普通函数、[独立 CLI](../../../plugins/cli/examples/command-tree/standalone.md) 和 JR 动作都返回 5。改传空文本时，前两者返回 0，JR 按动作的 Schema 拒绝。

| 使用方与最小操作 | 结果与失败边界 | 依赖、维护与验证入口 |
| --- | --- | --- |
| 只读数据或查声明 | 展开引用并找到 `count`；错误签名不阻止查动作和文档；直接要求执行则缺包 | [声明](../../../plugins/declarations/README.md)、Project、CLI、Inputs、DSL、Contracts 和 Paths。七包只恢复生产依赖，无内核 |
| 解析命令行 | 笔记计数 5，缺参退出 2，帮助不执行业务 | CLI、Contracts、Inputs、DSL 和 Paths 五包。[命令树](../../../plugins/cli/README.md)回调只调函数，不经 JR |
| 在 JR 动作中换实现 | 同一输入计数 5，`transform` 分别大写和加括号。按别名只能查到提供方显式导出的入口 | [回调示例](../../../examples/plugin-callbacks.md)；[命令与安装](../../testing/entrypoints.md)用源码和插件包对照 |
| 调用原生命令和子进程 | Decision 查询成功，非法选择器和错误参数分别退出 1、2；Python 借用期间保持进程，归还后闲退 | [原生进程](../../testing/integrations.md#原生命令对照)需要相应可执行文件，测试用本地 0.2.8 与 Python 标准库 |
| 静态输入与用户偏好 | 固定值和批次输入相同。专属偏好覆盖共享值，撤销后回退。普通设置得到 80，执行请求得到 85 | [Settings](../../../plugins/settings/README.md) 仅执行动态请求时需要执行器。给 Node 用户的随版库已包含它 |
| 提交动作与续查 | 纯客户端在无调度内核时仍可提交，5 字节的本地附件可上传。显式指定调度才需要策略检查 | [客户端](../../../plugins/service/docs/clients/python-rust.md)和 [Runtime](../../../plugins/runtime/README.md)。另用[回环服务](../../testing/service.md)验收受理、断线、取消和原单续查 |

## 从选包到升级

| 消费目标 | 观察 | 复验入口 |
| --- | --- | --- |
| 同一实现供应整包和单独的库 | 移走作者目录，读出生成资源，严格类型检查能找到手写声明。整包还可通过 JR 计数，选库不检查未选的动作 | [Node 库和混合包](../../../plugins/build/docs/package.md)、[对照](../../../tests/distribution/node-library.integration.ts) |
| 预取后启用，再从同一来源更新 | 同一路径的 `./` 差异不改锁。父项目换版、子件改绑别名或增减层级后仍以原锁核对。清缓存也不能同版换件 | [发行清单](../../../plugins/install/docs/releases.md)、[双层索引](../../../tests/installation/sources.test.ts) |
| 离线应用 | 接收端只需兼容的 Node 和安装包。源码与来源移开后仍能运行，升级保留用户数据与现场设置；损坏的包不能接管原入口 | [目录安装](../../../plugins/delivery/docs/directory.md)、[独立消费](../../../tests/distribution/project-delivery.integration.ts) |
| 不随默认环境准备的扩展 | Magpie 的 `/native` 可从包导入；Mihomo 的 Node 观测、测量、类型和 JR 摘要可用。System One 的两种合成通道都成功，安装中没有 Magpie 或 Metrics | [扩展联验](../../testing/integrations.md#独立插件与统计库)。System One 的 review 示例另需 Magpie，由仓库开发脚本通过公开构建动作准备 |

## 把插件组合回 JR

[根清单](../../../jr.yaml)挂载构建、安装管理、本地执行、服务和设置等插件。构建运行时与启动模块取自提供方的包导出。开发环境还没安装时，准备脚本按源码路径读取 Contracts 的基础判断；业务入口不依赖这个引导步骤。

- 在[重排测试](../../../tests/distribution/root-manifest.integration.ts)中只让提供方移动四个实现文件并更新导出，另换 CLI 动作。
  根脚本仍构建 JR，源码和制品的全局命令都能构建当前项目。移开源码后，安装脚本仍可显示帮助，应用启动脚本能拒绝无效命令，随版动作可用。
- 按[两轮自举](../../development/build.md#保留第二轮制品)用默认开发依赖先跑 `bun run build`，再用首轮全局入口构建同一份源码。两轮的 `check` 均成功。
  单文件逐字节相同，131 项资源一致；`build.json` 的 892 项输入仅排列顺序不同。
- 两轮都从笔记项目生成独立命令。单独取出命令再执行，`count "  Notes  "` 得到 5，`title format " Notes  " --upper` 得到 `NOTES`，帮助正常，缺参退出 2。
  独立运行不需要作者源码；重建 JR 仍需要源码和开发依赖。

## 验证范围

- **开发工具**：文档与项目审阅各自读取所需字段。独立文档审阅不受 CLI 签名错误影响。开发探针与五组[源码测量](../../development/performance.md)需要对应的开发环境。启动、执行、Runtime 和服务测量实跑，媒体测量用替身确认启动参数。
- **[独立扩展](../../../plugins/README.md#可选项目)**：在 `575e673`，System Monitor 以 `gpu: false` 从 Node 和 JR 调用快照和短时序列，只检查结构与计数。
- **Pick Board**：带齐 11 项资源，移开源码后帮助成功，缺参退出 2，空对象缺 `mapFile` 退出 1；未实际评选。
- **媒体工具**：四个媒体插件的帮助可读，重复的 YAML 键会被拒绝。
- **外部前提**：用模拟管道、合成通道和本地响应检查扩展；未连接真实网关、R2、Windows 服务或 GPU。媒体检查不替代完整 Python 与 FFmpeg 联调。mdpeek 未提供外部发行物。
- **跨语言**：Python 与 Rust 交付源码各通过两项原生测试。离线环境缺少 `setuptools==82.0.1`，未验证 wheel 制作和安装。
  仅在临时副本中把这两步替换为复制交付源码到空 venv，复验文档示例与两种语言互查原单。
- **环境**：验证的是本机源码、临时制品和隔离安装，不是远端发布、真实服务升级、Windows 命令链接或调度内核独立验收。
