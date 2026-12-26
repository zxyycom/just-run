# 维护根清单

修改[根清单](../../jr.yaml)时，先按[现行字段](../projects/manifest.md)找到对应入口。维护命令时区分两类：

- **公开命令**：`jr` 和 `global-jr` 共用 `$/defs/cli`。沿 `commands.$merge` 找到声明子命令的插件，修改签名、帮助和绑定。
  例如 `builder#cli` 通过[制品命令](../../plugins/distribution/jr.yaml)挂载[构建插件](../../plugins/build/jr.yaml)的 `build` 和 `publish`，使用[默认构建和本地发行](../../plugins/build/artifacts.md#构建与发布)。
- **作者命令**：顶层 `commands` 选择[正式发行](../../requests/release.yaml)、[文档审阅](../../requests/docs.yaml)和[启动测量](../../requests/measure-startup.yaml)等请求。它们与普通请求共用 `plugins`，仅开发时需要的绑定按[开发用途](../projects/manifest.md#运行依赖与作者命令)标记。
  `release` 通过回调组合版本联动、构建、本地发行、离线打包和摘要核对。验收流程见[复验候选](releasing.md#本机复验候选)。

新增约定时，说明字段路径、由谁读取和省略时的行为，核对与已有字段的冲突。
按[清单演进方向](../records/decisions/261225-locate-plugin-inputs-by-convention.md)，字段位置由项目统一约定，业务格式和校验交给使用数据的插件。

按[范本选择原则](../records/decisions/261217-treat-jr-yaml-as-a-project-example.md)在普通项目中试用。声明命令可参考[笔记项目](../../examples/command-tree/jr.yaml)；要转交原始参数，再参考根入口的[参数转发](../../plugins/cli/inputs.md#转交原始参数)。

以本地执行为例，在仓库根用 `bun run just-run run --help` 看参数，用 `bun run just-run inspect plugins/local/jr.yaml` 查[展开的声明](../projects/create.md#读取展开后的清单)。

## 按职责定位实现

审阅一项能力时，先确定调用方使用的[入口](composition.md)，有清单时再看所选声明，按[报告字段](../../plugins/extensions/project-review/README.md#读报告)区分依赖发生的阶段。
目录外引用是线索，独立交付仍须在隔离目录中复跑。

- [Contracts](../../plugins/contracts/README.md) 定义数据和绑定，[Schema](../../plugins/schema/README.md) 校验动作契约，[CLI](../../plugins/cli/syntax.ts) 解释命令签名，[DSL](../../plugins/dsl/README.md) 读取文档和请求。
- [本地执行](../../plugins/local/README.md)、[托管服务](../../plugins/service/README.md)和 [Runtime](../../plugins/runtime/README.md)共用[执行层](../../plugins/execution/README.md)。
  [调度适配](../../plugins/execution/scheduling/scheduler.ts)调用独立内核。
- [源码启动器](../../plugins/launcher/source.ts)从宿主清单读取[启动参数](../../plugins/build/standalone.md#运行时与启动参数)，与独立制品共用 [Launcher](../../plugins/launcher/package.json) 公开的 `start` 函数。
  Launcher 提供 [check](../../plugins/launcher/check.ts)，[使用说明插件](../../skills/just-run/jr.yaml)提供 `skill`。
- [管理插件](../../plugins/manager/README.md)选择[目标项目](../../plugins/manager/target.ts)，负责[命令分派](../../plugins/manager/dispatch.ts)和查询。安装作者目录时，还提供[构建与本地发行](../../plugins/build/author.ts)。
- [安装插件](../../plugins/install/README.md)维护依赖与命令部署，包操作交给 [pnpm 插件](../../plugins/pnpm/README.md)。
- CLI 处理[终端结果](../../plugins/cli/terminal.ts)，输入插件负责[读取请求和准备附件](../../plugins/inputs/README.md)。
- [可选工具](../../plugins/README.md#可选项目)按声明选择交付内容。`plugins/extensions/` 用于整理扩展源码。
- [Actions](../../plugins/actions/README.md) 读取本地动作。[Declarations](../../plugins/declarations/README.md) 描述项目和清单引用；[列出命令与动作](../../plugins/declarations/discovery.ts)只需声明，[准备调用](../../plugins/local/requests.ts)还需执行能力。
- 跨清单查询和调用都按声明[定位依赖](../../plugins/sources/README.md)，读取[发行契约](../../plugins/sources/release.ts)和[本地锁与缓存](../../plugins/sources/cache.ts)。
- [管理命令](../../plugins/manager/settings.yaml)从项目发现设置，[Settings](../../plugins/settings/README.md)负责取值。
- [构建](../../plugins/build/README.md)处理独立入口和制包。[制品命令](../../plugins/distribution/README.md)再组合[离线交付](../../plugins/delivery/README.md)。普通项目可直接[分发命令树](../../plugins/build/artifacts.md#分发命令树)；自定义构建请求和 [`resources.call`](../../plugins/build/resources.md) 会运行作者代码。

同仓源码包用 `package.json` 的 `exports` 指定可导入的入口。例如[服务](../../plugins/service/package.json)用 `link:` 声明对[路径检查](../../plugins/paths/README.md)的依赖，从 `@just-run/paths` 导入。
这类链接用于本仓开发。独立交付时，按[插件包规则](../../plugins/build/package.md)核对消费方实际能加载的文件和依赖。

[仓库脚本](../../scripts/)负责准备依赖、选择测试和组装本仓资源与发行物。
[资源脚本](../../scripts/resources.ts)按插件的公开动作定位随版模块。[Delivery](../../plugins/delivery/package.json) 的 `./install` 和 `./start` 是给构建器的脚本入口，只取路径，不在构建进程中导入执行。
