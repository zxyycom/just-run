# 按消费方查 jr.yaml 字段

JR 从 `jr.yaml` 的约定位置选取输入，接收输入的插件解释和校验内容。例如，把命令树放在 `exports.cli`，JR 才会按根命令名发现它。放在自定义字段里，[展开清单](../../plugins/manager/docs/query.md#读取展开后的清单)能看到数据，[查公开入口](exports.md#查公开入口)却找不到这条命令。

字段路径从顶层开始。只想[给函数加入口](exports.md#给计数函数声明入口)时，不必填完整张表。直接调用插件时，按该入口的参数约定传值，不必先写一份清单。

- [命令、动作与依赖](#公开入口与依赖) · [作者命令与开发绑定](#运行依赖与作者命令) · [可选包](#可选包依赖)
- [服务与部署](#服务与部署) · [构建与交付](#构建与交付)
- [编写入口示例](#编写入口示例) · [复用声明](#复用声明)

## 公开入口与依赖

| 谁要用 | 读取的字段 | 写什么 |
| --- | --- | --- |
| 当前项目的命令和请求 | `plugins` | 名字 → 内部动作或[直接依赖](#运行依赖与作者命令)。供本层使用，不自动公开 |
| 动作调用方 | `exports.actions` | 动作名 → [模块、具名函数](../../plugins/actions/docs/binding.md#模块与声明)、[组合请求](../../plugins/actions/docs/binding.md#项目入口)或本地[原生命令](../../plugins/actions/docs/binding.md#原生命令)。例如 `sum: ./math.mjs#add` 供 `$sum` 调用 |
| 依赖此清单的请求或命令树 | `defaultAction` | 公开动作名。指定后可[按依赖别名调用](exports.md#包依赖与默认动作)，省略时须写动作名 |
| JR 命令分派 | `exports.cli` | 根命令名 → [命令树](../../plugins/cli/README.md)、[挂载引用](commands.md#组合已有命令)、[脚本](commands.md#已有命令)或 [YAML 请求](commands.md#yaml-命令的终端输出)。也可写[签名 → 调用目标](../../plugins/cli/README.md#路径与别名) |
| `jr` 启动器 | `defaultCli` | 本层公开的[默认命令树名称](commands.md#指定默认命令树)。省略时按根命令名分派 |
| 本地执行环境 | `limits` | 额度名 → 共享上限。动作用 `uses` 声明初始占用，请求可再限制[本批额度](../../plugins/execution/docs/scheduling.md#限制本批用量) |
| 设置管理命令 | `settings` | 用 [`fields` 或 `schema` 声明字段](../../plugins/settings/docs/development.md#选择字段声明)。使用设置的入口负责[读取生效值](../../plugins/settings/docs/development.md#从-node-调用) |
| 入口查询与帮助 | `examples` | [调用样本数组](#编写入口示例)。清单顶层、命令节点和动作可以各写一份 |
| 清单展开 | `defs` | 具名的[可复用片段](#复用声明)。不会单独公开为命令或动作 |

命令和动作可以单独公开。省略 `exports` 与写 `exports: {}` 的[可见范围](exports.md#路径与可见性)相同。默认入口只从对应的公开声明中选，不会替你导出一个私有绑定。

### 运行依赖与作者命令

`plugins` 下的键是当前项目选用的名字。以下写法各自独立：

| 绑定示例 | 在哪里找实现 |
| --- | --- |
| `sum: ./math.mjs#add` | 私有动作，直接用 `$sum` 调用 |
| `book: ../command-tree/jr.yaml` | [相邻项目的清单](exports.md#从另一份清单调用动作)，跟随源码变化 |
| `book: {package: "@team/notebook"}` | [已安装的直接包依赖](exports.md#包依赖与默认动作)，由包管理器选版 |
| `book: {release: notebook, version: ^1.0.0}` | [JR 发行依赖](../../plugins/install/docs/releases.md#在本地项目中按名称声明依赖)，按使用方的 `jr.lock` 选版 |

后三种都可按别名[查实际来源](../../plugins/manager/docs/query.md#选择查询范围)、调用 `$book.动作名` 或[运行提供方的命令](../../plugins/manager/docs/query.md#调用直接依赖的命令)。查询和运行不代替[安装依赖](../../plugins/install/docs/dependencies.md#恢复已有依赖)。

**顶层 `commands`** 把作者命令名映射到[请求文件](../../plugins/actions/docs/binding.md#项目入口)，与普通请求共用 `plugins`，交付时移除。命令树里的 `commands` 声明子命令，面向使用方。

**`plugins.<名字>.dev`** 由构建和打包入口读取。例如，下面的绑定只在开发时需要：

```yaml
plugins:
  review: {module: ./review/jr.yaml, dev: true}
```

`dev: true` 默认排除该绑定，要随制品提供它，在[构建或打包请求](../../plugins/build/docs/artifacts.md#从源码构建或制包)中传 `bindings: {review: include}`。标记不改变安装、锁定、调用或公开范围，也不允许缺包。

### 可选包依赖

提供方可以把已在自身 `package.json` 声明的直接包依赖标为可选：

```yaml
plugins:
  extra: {package: "@example/extra", optional: true}
```

JR 在声明方的 `node_modules` 中查找包；pnpm 虚拟仓中也可用同一依赖单元为该项目准备的同级链接。消费方目录中的同名包不能替代该直接依赖。

`optional: true` 只让确实未安装的包获得[回调缺席语义](../../plugins/actions/docs/binding.md#可选回调缺包时)；包管理器的 `optionalDependencies` 控制安装，两者各自声明。未声明依赖、断链、包身份不符或安装损坏仍报错。

缺席绑定保留其名称，点名时不会转向同名本地动作；挂载命令仍须找到实现。托管接入必须能固定绑定身份，不能用缺席回调替代。

## 服务与部署

| 谁要用 | 读取的字段 | 写什么 |
| --- | --- | --- |
| 服务的[自动触发规则](../../plugins/service/docs/operations/events.md#自动触发) | `exports.triggers` | 规则名 → `{objects, when, request}`。由服务入口或服务配置选用，声明本身不启动任务 |
| 接入项目的服务实例 | `exports.services`、`defaultService` | 服务入口名 → `{actions: [动作名], triggers: [规则名]}`，默认入口另按名称指定。见[声明服务入口](#声明服务入口) |
| 选择执行方的本地调用 | `deployment` | 当前动作名 → `{action, instance?, version?}`。`action` 是服务端动作名，省略 `instance` 时用 `default`。见[绑定与授权](invocation.md#将原命令绑定到实例) |

### 声明服务入口

服务入口的 `actions` 至少列一个本项目公开动作，`triggers` 可省略。两份名单各自不重复。

[监测项目](../../examples/monitor/jr.yaml)在 `exports.services` 中提供两个入口：

- `manual: {actions: [check]}` 只开放检查。
- `watch: {actions: [check, notify], triggers: [low]}` 还启用提醒。

顶层 `defaultService: watch` 在接入时省略 `entry` 才生效，不改变 `defaultCli` 或 `defaultAction`。

在提供方根目录用 [`global-jr inspect`](../../plugins/manager/docs/query.md#读取展开后的清单) 核对 `exports.actions` 和 `exports.triggers`。规则只能使用入口选中的动作，嵌套动作和回调也要列入 `actions`。

部署方在目标实例[预览并确认接入](../../plugins/service/docs/operations/attachments.md#接入监测项目试跑余额提醒)，再用 [`global-jr service manage inspect`](../../plugins/service/docs/operations/management.md#管理服务) 查实际启用的动作和规则。

## 构建与交付

| 谁要用 | 读取的字段 | 写什么 |
| --- | --- | --- |
| 入口查询与 [JR 发行](../../plugins/build/docs/artifacts.md#构建与发布) | `name`、`version`、`description` | 项目名、精确版本字符串和用途。源码运行可省略，名称默认取目录名，版本默认 `local`。[插件包](../../plugins/build/docs/package.md#交付可组合的插件包)的包名和版本由 `package.json` 提供 |
| 加载声明的 JR | `runtime` | 可选，要求与运行中的 Just Run 版本精确匹配，不是工具自身的 `version` |
| 构建独立命令 | `buildRuntime` | 已导出的命令树名称 → 本地运行时路径或 `{module, start?, options?, file?}`，见[运行时与启动参数](../../plugins/build/docs/standalone.md#运行时与启动参数) |
| 构建命令要启动的子进程 | `buildWorkers` | [内部入口名 → 本地 JS/TS 模块](../../plugins/build/docs/standalone.md#随命令交付子进程入口) |
| 构建与打包 | `resources` | [列出文件、读取路径映射或在构建时生成资源](../../plugins/build/docs/resources.md#随项目交付资源) |
| 目录交付 | `deliveryPortable` | 确认跨平台可用后再声明 `true`，还要核对随包的 JR 和依赖，见[可移植条件](../../plugins/delivery/docs/directory.md#作者如何声明可移植性) |

以 Just Run 自身为例：`exports.cli.jr` 和 `exports.cli.global-jr` 公开同一棵命令树，`defaultCli: jr` 选默认入口。两份 `buildRuntime` 声明复用 `defs.runtime.file`，[共用一个输出文件](../../plugins/build/docs/standalone.md#示例jr-如何共用一个文件)。

在 Just Run 源码根目录执行 `global-jr build` 使用内置构建。目标项目若声明了顶层 `commands.build`，则优先执行该[作者请求](../../plugins/build/docs/artifacts.md#作者请求与内置实现)。

## 编写入口示例

在入口声明里写 `description`、`help` 和 `examples`。示例只声明调用数据；示例用到的请求、配置和模块要另随 [`resources`](../../plugins/build/docs/resources.md#随项目交付资源) 交付。
脚本和动作的路径简写可换成带 `module` 的对象。
根入口省略 `description` 时沿用项目说明。调用样本由作者提供，用[入口查询](exports.md#查公开入口)检查实际展示。

- **动作**：数组里的每一项直接作为动作输入。要传一次数组，写 `examples: [[1, 2]]`。即使输入含 `input`、`expected`，它们仍是业务字段。验收条件和预期另存，不包装或改写样本。
- **命令树**：按[当前节点的参数规则](../../plugins/cli/README.md#给命令写帮助和示例)写对象，纯分组可写指路文本。子命令单独查询，不把父级示例当成子命令的输入。
- **脚本**：可约定 `examples: [{args: [profiles]}]` 表示传给脚本的参数数组。脚本自行解析，JR 只展示。

### 示例的展示顺序

详情优先列 `examples`，`examples: []` 明确没有样本。动作只写 `example` 时，整个值算一项，数组也不拆开。
根入口两个字段都省略时才沿用项目样本；项目也没写则省略。

详情中的单数 `example` 优先取显式单数，否则取复数首项。动作文本的 `{name}` 只在单数中替换。命令的文本和参数对象见[命令示例](../../plugins/cli/README.md#给命令写帮助和示例)。

## 复用声明

清单不会自动继承包元数据。把数据引用写成整个字段值，用 [`global-jr inspect`](../../plugins/manager/docs/query.md#读取展开后的清单) 核对展开结果。说明文字里的路径不插值。

| 写在清单里的值 | 由谁解释 |
| --- | --- |
| `version: ./package.json#/version` | 清单读取器取出同目录包清单的版本字段 |
| `schema: ./contracts.yaml#/request` 或 `schema: $/defs/request` | 清单读取器取出整个契约；契约内的 `$ref` 交给 [JSON Schema](../../plugins/actions/docs/contracts.md#复用-schema) |
| `schema: ./request.yaml` | `inspect` 保留文件路径，绑定动作时才读入整份 Schema |
| `module: ./text.mjs#count` | 模块加载器选择具名函数；`#count` 不是数据指针 |

数据引用相对声明文件定位，只读项目内的 JSON 或 YAML，安装包以包根为界。越界、经过符号链接、缺少字段或循环都会报错。引用[相邻项目](exports.md#从另一份清单调用动作)时直接指定清单路径。

例如 `./parts/action.yaml#/send` 中的 `./send.mjs` 指向 `parts/send.mjs`，`$/defs/text` 取同一份 `action.yaml` 的定义。

外置命令片段中的模块相对片段文件定位，[挂载引用](commands.md#选择挂载范围)如 `book#cli/view.ts` 则按别名和命令名查找。

嵌套分组省略 `commands` 时，模块仍相对片段定位。单个无参数根命令下，`module` 和 `native` 会被当作入口字段；用它们做子命令名时，显式写在 `commands` 下。

在清单的声明位置可以写 `$/` 开头的文档内路径。例如：

- 绑定和导出：`plugins`、`exports.actions`、`exports.cli` 的表项。
- 命令树：`commands`、`options` 的表项和 `call` 的值。
- 构建：`buildRuntime`、`buildWorkers` 的表项。

对照[笔记清单](../../examples/command-tree/jr.yaml)区分引用和调用：

- `title: $/defs/titles` 等价于 `title: {$ref: '#/defs/titles'}`，展开后得到一组子命令。
- `count <text>` 和动作 `count` 都用 `$merge` 引入 `$/defs/countSamples`，共用两份输入样本。
- `call: $count` 选择动作 `count`。若在 `defs` 里新增同名片段，`$/defs/count` 引用该片段，`$count` 仍指向动作。

要复用分组并改写摘要，把 `title: $/defs/titles` 换成下面的表项。合并后保留 `titles.commands`：

```yaml
title:
  $merge:
    - $/defs/titles
    - {description: 处理笔记标题}
```

[请求](../../plugins/dsl/docs/requests.md#引用与合并)也能用 `$ref` 和 `$merge`，但不支持清单的 `$/` 简写和跨文件取值。命令帮助里的 `{cli}` 和 `{name}` 由 [CLI 展示时替换](../../plugins/cli/README.md#给命令写帮助和示例)。
