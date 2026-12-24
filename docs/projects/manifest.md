# 项目清单字段

按用途查 [`jr.yaml`](create.md#项目清单)。字段路径从顶层开始；`exports.cli` 表示 `exports` 下的 `cli`。先看[路径与可见性](create.md#路径与可见性)，再用 [`project inspect`](create.md#读取展开后的清单) 核对展开结果。

## 公开入口与依赖

| 字段 | 何时写 | 值与作用 |
| --- | --- | --- |
| `exports.actions` | 公开动作 | 动作名 → 模块、具名函数、组合请求或本地[原生命令](../plugins/binding.md#原生命令)。例如 `sum: ./math.mjs#add` 供 `$sum` 调用。约束写在[动作声明](../plugins/binding.md#模块与声明)中 |
| `defaultAction` | 指定[默认动作](create.md#包依赖与默认动作) | 填公开动作名。使用方可以直接按依赖别名调用 |
| `exports.cli` | 公开命令 | 根命令名 → [命令树](../../plugins/cli/README.md)、[Node 脚本](commands.md#已有命令)或 [YAML 请求](commands.md#yaml-命令的终端输出)。也可直接写[带参数的签名](../../plugins/cli/README.md#路径与别名) → 调用目标 |
| `defaultCli` | 指定项目的默认命令树 | 填写本项目 `exports.cli` 中已导出的[结构化命令树名称](commands.md#指定项目默认命令树)，如 `tools` |
| `examples` | 提供[调用样本](#编写入口示例) | 在项目、动作或命令节点上写数组。动作写业务输入，命令写参数对象，纯分组可写指路文本 |
| `plugins` | 声明运行依赖 | 别名 → 动作声明、项目清单地址、[直接包依赖](create.md#包依赖与默认动作)或[发行项目名](../installation/releases.md#在本地项目中按名称声明依赖)。用 `别名.公开名` 引用依赖项目的公开入口 |
| `defs` | 复用声明 | 供[本地复用](#复用声明)的具名片段；依赖方还可按路径[挂载源码命令](commands.md#组合已有命令) |
| `settings` | 声明插件设置 | 用 [`fields` 或 `schema` 声明字段](../../plugins/settings/README.md#选择字段声明)，默认自用。稳定标识取 `id`，省略时取提供方包名。需要默认设置的入口[主动读取](../../plugins/settings/README.md#从-node-调用) |
| 顶层 `commands`、`devPlugins` | 提供作者命令 | `commands` 把命令名映射到[请求文件](../plugins/binding.md#项目入口)。执行作者命令时还可用 `devPlugins` 声明的开发依赖。两者都不作为公开入口交付 |
| `limits` | 多次调用争用资源 | 额度名 → 共享上限。动作声明初始占用 `uses`，请求可再限制[本批额度](../execution/requests.md#调度) |

提供方可以把已在自身 `package.json` 声明的直接包依赖标为可选：

```yaml
plugins:
  extra: {package: "@example/extra", optional: true}
```

JR 按声明 `package` 的项目查找直接依赖。在 pnpm 的 `.pnpm` 虚拟仓里可以使用同一依赖单元的同级链接；平铺在消费方 `node_modules` 里的同名包不能替代提供方的依赖。

只有该直接依赖确实未安装时，JR 才允许[回调位置延后缺包诊断](../plugins/binding.md#回调参数)。包管理器的可选依赖设置不会自动赋予 JR 这一语义。未声明依赖、断链、包身份不符或已安装但损坏仍报错。直接调用或挂载缺失目标也会失败，点名缺失动作时不能由同名本地动作接管。托管组合不能固定缺席的绑定身份时，接入会拒绝。

## 服务与部署

| 字段 | 何时写 | 值与作用 |
| --- | --- | --- |
| `exports.triggers` | 提供[自动触发规则](../hosting/events.md#自动触发) | 规则名 → `{objects, when, request}`。由服务入口或服务配置选用，声明本身不启动任务 |
| `exports.services`、`defaultService` | 为托管选择一组公开动作与规则 | 服务入口名 → `{actions: [动作名], triggers: [规则名]}`。见[声明与接入](#声明服务入口) |
| `deployment` | 将项目动作交给实例 | 当前动作名 → `{action, instance?, version?}`。`action` 是服务端动作名；省略 `instance` 时用 `default`。见[绑定与授权](../execution/overview.md#将原命令绑定到实例) |

### 声明服务入口

服务入口的 `actions` 至少列一个本项目公开动作，`triggers` 可省略。两份名单各自不重复。

例如[监测项目](../../examples/monitor/jr.yaml)在 `exports.services` 中提供两种选择：`manual: {actions: [check]}` 只开放检查，`watch: {actions: [check, notify], triggers: [low]}` 还启用提醒。动作取自 `exports.actions`，规则取自 `exports.triggers`。顶层 `defaultService: watch` 只在接入时省略 `entry` 才生效，不改变 `defaultCli` 或 `defaultAction`。

在提供方根目录用 [`global-jr project inspect`](create.md#读取展开后的清单) 查声明。入口中的规则只能使用该入口选中的动作，嵌套动作和回调也要列入 `actions`。部署方在选定的实例上[预览并确认接入](../service/attachments.md#接入监测项目试跑余额提醒)，再用 [`global-jr service manage inspect`](../hosting/management.md#管理服务) 查实际启用的动作和规则。

## 构建与交付

| 字段 | 何时写 | 值与作用 |
| --- | --- | --- |
| `name`、`version`、`description` | 发布 JR 发行版 | 项目名、精确版本字符串和用途。源码运行可省略，名称默认取目录名，版本默认 `local`。[插件包](../distribution/package.md#交付可组合的插件包)的包名和版本由 `package.json` 提供 |
| `runtime` | 限定 Just Run 版本 | 可选，要求与运行中的 Just Run 版本精确匹配；与工具自身的 `version` 分开 |
| `buildRuntime` | 为命令树指定运行时、启动参数或输出名 | 已导出的命令树名称 → 本地运行时路径或 `{module, start?, options?, file?}`，见[运行时与启动参数](../distribution/standalone.md#运行时与启动参数) |
| `buildWorkers` | 命令需自行启动子进程 | [内部入口名 → 本地 JS/TS 模块](../distribution/standalone.md#随命令交付子进程入口) |
| `resources` | 随版本交付文件 | [列出文件、读取路径映射或在构建时生成资源](../distribution/resources.md#随项目交付资源) |

[Just Run 根清单](../../jr.yaml)中，`exports.cli.jr` 和 `exports.cli.global-jr` 引用同一棵命令树，两个 `buildRuntime` 表项通过 `defs.runtime.file` [共用一个输出文件](../distribution/standalone.md#输出文件与入口选择)。`defaultCli: jr` 指定默认入口。顶层 `commands.build` 则指定在这个项目中执行 `global-jr build` 时使用的[构建请求](../distribution/build.md#构建与发布)。

## 编写入口示例

在项目或入口声明里写 `description`、`help` 和 `examples`。脚本和动作的路径简写可换成带 `module` 的对象。未写 `description` 时沿用项目说明。只有函数也能调用，无需猜测示例或约束。用[入口查询](create.md#查公开入口)检查实际展示。

- **动作**：数组里的每一项直接作为动作输入。要传一次数组，写 `examples: [[1, 2]]`。即使输入含 `input`、`expected`，它们仍是业务字段。验收条件和预期另存，不包装或改写样本。
- **命令树**：按[当前节点的参数规则](../../plugins/cli/README.md#给命令写帮助和示例)写对象，纯分组可写指路文本。子命令单独查询，不把父级示例当成子命令的输入。
- **脚本**：可约定 `examples: [{args: [profiles]}]` 表示传给脚本的参数数组。脚本自行解析，JR 只展示。

**兼容旧声明**：详情优先列 `examples`；动作只有 `example` 时，将它整体作为一项，数组也不拆开。根入口两字段都缺省才回退到项目，项目也没写则省略。`examples: []` 明确没有样本。

兼容字段 `example` 优先取显式单数，否则取复数首项。动作文本的 `{name}` 只在这个兼容字段替换。命令的文本和参数对象见[命令示例](../../plugins/cli/README.md#给命令写帮助和示例)。

## 复用声明

清单不会自动继承包元数据。把数据引用写成整个字段值，用 `global-jr project inspect` 核对展开结果。说明文字里的路径不插值。

| 写在清单里的值 | 由谁解释 |
| --- | --- |
| `version: ./package.json#/version` | 清单读取器取出同目录包清单的版本字段 |
| `schema: ./contracts.yaml#/request` 或 `schema: $/defs/request` | 清单读取器取出整个契约；契约内的 `$ref` 交给 [JSON Schema](../plugins/contracts.md#复用-schema) |
| `schema: ./request.yaml` | `inspect` 保留文件路径，绑定动作时才读入整份 Schema |
| `module: ./text.mjs#count` | 模块加载器选择具名函数；`#count` 不是数据指针 |

数据引用相对声明它的文件定位，只读项目内的 JSON 或 YAML，安装包以包根为界。例如 `./parts/action.yaml#/send` 里的 `./send.mjs` 指向 `parts/send.mjs`，其中的 `$/defs/text` 取同一份 `action.yaml` 的定义。越界、经过符号链接、缺失字段或循环都会报错。要引用[相邻项目](create.md#本地项目)，用清单路径而不是跨目录取字段。

清单的声明位置可以写 `$/` 开头的文档内路径，例如 `plugins`、`exports.actions`、`exports.cli`、`buildRuntime`、`buildWorkers` 的表项、命令树中的 `commands`、`options` 表项和 `call`。在[笔记清单](../../examples/command-tree/jr.yaml)中：

- `title: $/defs/titles` 等价于 `title: {$ref: '#/defs/titles'}`，展开后得到一组子命令。
- `count <text>` 的 `call: $count` 选择动作 `count`。该命令与动作都通过 `$merge` 引入 `$/defs/countSamples`，共用两份输入。即使 `defs` 里有同名的 `count`，`$/defs/count` 取的是片段，`$count` 仍指向动作。

要复用分组并改写摘要，把 `title: $/defs/titles` 换成下面的表项。合并后保留 `titles.commands`：

```yaml
title:
  $merge:
    - $/defs/titles
    - {description: 处理笔记标题}
```

[请求](../execution/requests.md#引用与合并)也能用 `$ref` 和 `$merge`，但不支持清单的 `$/` 简写和跨文件取值。命令帮助里的 `{cli}` 和 `{name}` 由 [CLI 展示时替换](../../plugins/cli/README.md#给命令写帮助和示例)。
