# 项目清单字段

按用途查 [`jr.yaml`](create.md#项目清单) 的字段。例如，`exports.actions` 公开动作，`exports.cli` 提供命令树或脚本。两者可以单独使用。

字段路径从顶层开始。先看[路径与可见性](create.md#路径与可见性)，再用 [`inspect`](create.md#读取展开后的清单) 核对展开结果。
`inspect` 也会显示自定义数据。要确认哪些命令和动作已公开，请[查公开入口](create.md#查公开入口)。

## 公开入口与依赖

先区别**提供什么**和**依赖谁**。编辑器在 `plugins` 下引用笔记项目就能使用它。只有 [`exports`](create.md#路径与可见性) 选出的入口才提供给下一个项目；省略该字段与写 `exports: {}` 相同。

| 字段 | 声明内容 |
| --- | --- |
| `exports.actions` | 动作名 → 模块、具名函数、组合请求或本地[原生命令](../../plugins/actions/binding.md#原生命令)。例如 `sum: ./math.mjs#add` 供 `$sum` 调用。约束写在[动作声明](../../plugins/actions/binding.md#模块与声明)中 |
| `defaultAction` | 填公开动作名。使用方可以直接按依赖别名调用 |
| `exports.cli` | 根命令名 → [命令树](../../plugins/cli/README.md)、[Node 脚本](commands.md#已有命令)或 [YAML 请求](commands.md#yaml-命令的终端输出)。也可直接写[带参数的签名](../../plugins/cli/README.md#路径与别名) → 调用目标 |
| `defaultCli` | 填写本项目 `exports.cli` 中已导出的[结构化命令树名称](commands.md#指定项目默认命令树)，如 `tools` |

- **`examples`**：用数组提供[调用样本](#编写入口示例)。项目、命令和动作可以各写一份。
- **`defs`**：存放[可复用的片段](#复用声明)。使用方也可按路径[挂载源码命令](commands.md#组合已有命令)。
- **`limits`**：额度名 → 共享上限。动作声明初始占用 `uses`，请求可再限制[本批额度](../../plugins/dsl/requests.md#调度)。
- **`settings`**：需要[管理用户偏好](../../plugins/settings/development.md#什么时候需要-settings)时，用 [`fields` 或 `schema` 声明字段](../../plugins/settings/development.md#选择字段声明)。使用设置的入口负责[读取生效值](../../plugins/settings/development.md#从-node-调用)。

### 运行依赖与作者命令

`plugins` 可以绑定私有动作，也可以给直接依赖取别名。直接依赖可填[相邻清单](create.md#本地项目)、[直接包依赖](create.md#包依赖与默认动作)或[发行项目名](../../plugins/install/releases.md#在本地项目中按名称声明依赖)。用 `global-jr deps --in .` 核对依赖别名。请求中写 `$别名.动作名`；[运行原命令](commands.md#调用直接依赖的命令)用 `global-jr exec --in . --from <别名> -- <命令名>`。

**区分两种命令**：`exports.cli` 面向使用方。顶层 `commands` 把作者命令名映射到[请求文件](../../plugins/actions/binding.md#项目入口)。作者命令和普通请求共用 `plugins`，交付时移除作者命令。

**按绑定选择交付**：在使用方标记 `dev: true`，让[构建和打包](../../plugins/build/artifacts.md#在请求中选择构建目标)默认排除该绑定。要随制品提供它，传入 `bindings: {review: include}`。例如：

```yaml
plugins:
  review: {module: ./review/jr.yaml, dev: true}
```

标记不改变安装、锁定、调用或公开范围。允许缺包需另行声明 `optional`。

### 可选包依赖

提供方可以把已在自身 `package.json` 声明的直接包依赖标为可选：

```yaml
plugins:
  extra: {package: "@example/extra", optional: true}
```

JR 在声明方的 `node_modules` 中查找包；pnpm 虚拟仓中也可用同一依赖单元为该项目准备的同级链接。消费方目录中的同名包不能替代该直接依赖。

`optional: true` 只让确实未安装的包获得[回调缺席语义](../../plugins/actions/binding.md#回调参数)；包管理器的 `optionalDependencies` 控制安装，两者各自声明。未声明依赖、断链、包身份不符或安装损坏仍报错。

缺席绑定保留其名称，点名时不会转向同名本地动作；挂载命令仍须找到实现。托管接入必须能固定绑定身份，不能用缺席回调替代。

## 服务与部署

| 字段 | 何时写 | 值与作用 |
| --- | --- | --- |
| `exports.triggers` | 提供[自动触发规则](../../plugins/service/hosting/events.md#自动触发) | 规则名 → `{objects, when, request}`。由服务入口或服务配置选用，声明本身不启动任务 |
| `exports.services`、`defaultService` | 为托管选择一组公开动作与规则 | 服务入口名 → `{actions: [动作名], triggers: [规则名]}`。见[声明与接入](#声明服务入口) |
| `deployment` | 将项目动作交给实例 | 当前动作名 → `{action, instance?, version?}`。`action` 是服务端动作名；省略 `instance` 时用 `default`。见[绑定与授权](../execution/overview.md#将原命令绑定到实例) |

### 声明服务入口

服务入口的 `actions` 至少列一个本项目公开动作，`triggers` 可省略。两份名单各自不重复。

[监测项目](../../examples/monitor/jr.yaml)在 `exports.services` 中提供两个入口：

- `manual: {actions: [check]}` 只开放检查。
- `watch: {actions: [check, notify], triggers: [low]}` 还启用提醒。

顶层 `defaultService: watch` 在接入时省略 `entry` 才生效，不改变 `defaultCli` 或 `defaultAction`。

在提供方根目录用 [`global-jr inspect`](create.md#读取展开后的清单) 核对 `exports.actions` 和 `exports.triggers`。规则只能使用入口选中的动作，嵌套动作和回调也要列入 `actions`。

部署方在目标实例[预览并确认接入](../../plugins/service/attachments.md#接入监测项目试跑余额提醒)，再用 [`global-jr service manage inspect`](../../plugins/service/hosting/management.md#管理服务) 查实际启用的动作和规则。

## 构建与交付

| 字段 | 何时写 | 值与作用 |
| --- | --- | --- |
| `name`、`version`、`description` | 发布 JR 发行版 | 项目名、精确版本字符串和用途。源码运行可省略，名称默认取目录名，版本默认 `local`。[插件包](../../plugins/build/package.md#交付可组合的插件包)的包名和版本由 `package.json` 提供 |
| `runtime` | 限定 Just Run 版本 | 可选，要求与运行中的 Just Run 版本精确匹配；与工具自身的 `version` 分开 |
| `buildRuntime` | 为命令树指定运行时、启动参数或输出名 | 已导出的命令树名称 → 本地运行时路径或 `{module, start?, options?, file?}`，见[运行时与启动参数](../../plugins/build/standalone.md#运行时与启动参数) |
| `buildWorkers` | 命令需自行启动子进程 | [内部入口名 → 本地 JS/TS 模块](../../plugins/build/standalone.md#随命令交付子进程入口) |
| `resources` | 随版本交付文件 | [列出文件、读取路径映射或在构建时生成资源](../../plugins/build/resources.md#随项目交付资源) |

以 Just Run 自身为例：`exports.cli.jr` 和 `exports.cli.global-jr` 公开同一棵命令树，通过 `defs.runtime.file` [共用一个输出文件](../../plugins/build/standalone.md#输出文件与入口选择)。`defaultCli: jr` 选默认入口。

在 Just Run 源码根目录执行 `global-jr build`，使用构建插件的[默认构建](../../plugins/build/artifacts.md#构建与发布)。若目标项目声明了 `commands.build`，则优先执行该作者请求。

要随包交付示例文件，把所需的请求、配置和模块列入 `resources`。写在 `examples` 里的只是调用数据。

## 编写入口示例

在入口声明里写 `description`、`help` 和 `examples`。脚本和动作的路径简写可换成带 `module` 的对象。
省略 `description` 时沿用项目说明。调用样本由作者提供，用[入口查询](create.md#查公开入口)检查实际展示。

- **动作**：数组里的每一项直接作为动作输入。要传一次数组，写 `examples: [[1, 2]]`。即使输入含 `input`、`expected`，它们仍是业务字段。验收条件和预期另存，不包装或改写样本。
- **命令树**：按[当前节点的参数规则](../../plugins/cli/README.md#给命令写帮助和示例)写对象，纯分组可写指路文本。子命令单独查询，不把父级示例当成子命令的输入。
- **脚本**：可约定 `examples: [{args: [profiles]}]` 表示传给脚本的参数数组。脚本自行解析，JR 只展示。

### 示例的展示顺序

详情优先列 `examples`，`examples: []` 明确没有样本。动作只写 `example` 时，整个值算一项，数组也不拆开。
根入口两个字段都省略时才沿用项目样本；项目也没写则省略。

详情中的单数 `example` 优先取显式单数，否则取复数首项。动作文本的 `{name}` 只在单数中替换。命令的文本和参数对象见[命令示例](../../plugins/cli/README.md#给命令写帮助和示例)。

## 复用声明

清单不会自动继承包元数据。把数据引用写成整个字段值，用 `global-jr inspect` 核对展开结果。说明文字里的路径不插值。

| 写在清单里的值 | 由谁解释 |
| --- | --- |
| `version: ./package.json#/version` | 清单读取器取出同目录包清单的版本字段 |
| `schema: ./contracts.yaml#/request` 或 `schema: $/defs/request` | 清单读取器取出整个契约；契约内的 `$ref` 交给 [JSON Schema](../../plugins/actions/contracts.md#复用-schema) |
| `schema: ./request.yaml` | `inspect` 保留文件路径，绑定动作时才读入整份 Schema |
| `module: ./text.mjs#count` | 模块加载器选择具名函数；`#count` 不是数据指针 |

数据引用相对声明文件定位，只读项目内的 JSON 或 YAML，安装包以包根为界。越界、经过符号链接、缺少字段或循环都会报错。引用[相邻项目](create.md#本地项目)时直接指定清单路径。

例如 `./parts/action.yaml#/send` 中的 `./send.mjs` 指向 `parts/send.mjs`，`$/defs/text` 取同一份 `action.yaml` 的定义。

外置命令片段中的模块相对片段文件定位，[挂载引用](commands.md#组合已有命令)如 `book#cli/view.ts` 则按别名和命令名查找。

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

[请求](../../plugins/dsl/requests.md#引用与合并)也能用 `$ref` 和 `$merge`，但不支持清单的 `$/` 简写和跨文件取值。命令帮助里的 `{cli}` 和 `{name}` 由 [CLI 展示时替换](../../plugins/cli/README.md#给命令写帮助和示例)。
