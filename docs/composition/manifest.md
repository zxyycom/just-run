# 按消费方查 jr.yaml 字段

JR 按约定的位置选取输入，插件解释和校验各自的内容。例如，根命令放在 `exports.cli` 才能被发现；挪到自定义字段后，[展开清单](../../plugins/manager/docs/query.md#读取展开后的清单)仍能看到数据，[查公开入口](exports.md#查公开入口)却找不到命令。

按 [YAML 文件格式](../../plugins/dsl/docs/requests.md#文件格式)编写清单，下文路径从顶层算起。只需公开函数时，从[计数示例](exports.md#给计数函数声明入口)开始。直接调用插件时，按它的入口契约传值。

- [公开入口与依赖](#公开入口与依赖) · [作者命令和开发绑定](#运行依赖与作者命令) · [可选包](#可选包依赖)
- [服务与部署](#服务与部署) · [构建与交付](#构建与交付)
- [指向完整用法](#指向完整用法) · [编写入口示例](#编写入口示例) · [复用声明](#复用声明)

## 公开入口与依赖

命令和动作可分别公开；省略 `exports` 与写 `exports: {}` 一样，[本层没有公开入口](exports.md#路径与可见性)。默认入口只能从本层对应的公开声明中选。

| 字段 | 谁使用 | 填写约定 |
| --- | --- | --- |
| `plugins` | 本层命令和请求 | 名字 → 内部动作或[直接依赖](#运行依赖与作者命令) |
| `exports.actions` | 动作调用方 | 动作名 → [模块函数](../../plugins/actions/docs/binding.md#模块与声明)、[组合请求](../../plugins/actions/docs/binding.md#项目入口)或本地[原生程序](../../plugins/actions/docs/binding.md#原生命令) |
| `defaultAction` | 直接依赖此清单的调用方 | 公开动作名。指定后可用[依赖别名](exports.md#包依赖与默认动作)代替 `别名.动作名` |
| `exports.cli` | 命令分派 | [签名和目标](../../plugins/cli/README.md#路径与别名)、[挂载的命令树](commands.md#组合已有命令)或[直接启动的脚本和请求](commands.md#已有命令) |
| `defaultCli` | `jr` 启动器 | [默认命令树](commands.md#指定默认命令树)的根名。省略时按命令名分派 |
| `capabilities` | Manager 的 `search` | 插件、动作和根命令各自[声明支持的用法](../../plugins/manager/docs/search.md#声明和查询同一组条件)，使用方可按直接依赖别名调整。多个条件在[同一组内匹配](../../plugins/capabilities/README.md#匹配规则) |
| `limits` | 本地执行环境 | 共享额度名 → 上限。动作占用和请求上限见[限制本批用量](../../plugins/execution/docs/scheduling.md#限制本批用量) |
| `settings` | 设置管理命令 | 插件的[设置声明](../../plugins/settings/docs/development.md#选择字段声明)。由使用设置的入口[读取生效值](../../plugins/settings/docs/development.md#从-node-调用) |
| `docs` | 详情查询与构建 | 插件、动作或命令节点自己的[阅读入口](../../plugins/declarations/README.md#阅读入口)，可带章节 |
| `examples` | 入口查询与帮助 | [调用样本数组](#编写入口示例)，可在项目、动作或命令节点声明 |
| `defs` | 清单展开 | 具名的[复用片段](#复用声明)，按引用位置解释 |

动作名、根命令名和绑定别名不得为空、带首尾空白、以 `$` 开头或使用保留名 `ref`、`merge`。

命令和动作可以同名；同一作用域内同类入口的最终名称不能冲突。依赖指定默认动作后，别名本身也占用一个动作名。

只有根命令名、没有参数签名时，`module` 和 `native` 会被当作入口字段。要用它们做子命令名，显式写在 [`commands`](../../plugins/cli/README.md#路径与别名) 下。

### 指向完整用法

插件、动作和命令节点各可写一个链接，如 `docs: ./docs/usage.md#准备输入`。文件路径相对声明方的清单目录，指向项目内的文件。省略时，插件默认查找 `README.md`，动作和命令没有自己的链接。

给命令组写 `docs` 时，把子命令放进 `commands`，包括名为 `docs` 的子命令。省略 `commands` 和 `call` 的简写组里，`docs` 是子命令名。

构建或打包时，用 [`resources` 交付文档](../../plugins/build/docs/resources.md#让入口跟随交付路径)。文件改名后，[点查详情](../../plugins/manager/docs/query.md#读取查询结果)取该版的交付位置，保留章节。

### 存放插件自己的数据

例如，动作预设可放在清单顶层或动作声明中。DSL [保留附加数据的原值](../../plugins/dsl/README.md#哪些值会展开)，调用方[显式传入](../../plugins/actions/README.md#按项目约定传入预设)后才成为动作实参。

[依赖选源](#运行依赖与作者命令)、[服务入口](#声明服务入口)和[回调参数契约](../../plugins/actions/docs/binding.md#回调参数)等专用输入仍须按各自允许的字段填写。

### 运行依赖与作者命令

`plugins` 下的键由使用方命名。以下写法各自独立：

| 绑定示例 | 怎样选实现 |
| --- | --- |
| `sum: ./math.mjs#add` | 内部动作，直接用 `$sum` 调用 |
| `book: ../command-tree/jr.yaml` | [相邻项目清单](exports.md#从另一份清单调用动作)，跟随源码变化 |
| `book: {package: "@team/notebook"}` | [已安装的直接包依赖](exports.md#包依赖与默认动作)，由包管理器选版 |
| `book: {release: notebook, version: ^1.0.0}` | 本地项目[按发行名声明](../../plugins/install/docs/releases.md#在本地项目中按名称声明依赖)，也可用[发行清单地址](../../plugins/install/docs/releases.md#指定发行清单)，按使用方的 `jr.lock` 选版 |

后三种都可按别名[查来源和入口](../../plugins/manager/docs/query.md#选择查询范围)，再调用已公开的 `$book.动作名` 或[运行原命令](../../plugins/manager/docs/query.md#调用直接依赖的命令)。缺依赖时先[按来源恢复](../../plugins/install/docs/dependencies.md#恢复已有依赖)。

直接写 YAML 路径时，`plugins` 把它当作依赖清单，`exports.actions` 和 `exports.cli` 把它当作组合请求。不同入口传给请求的值见 [`$input` 对照](../../plugins/actions/docs/binding.md#项目入口)。

顶层 `commands` 把作者命令名映射到请求文件，与普通请求共用 `plugins`，交付时移除。命令树内的 `commands` 则声明子命令。构建命令如何选用同名请求，见[作者请求与内置实现](../../plugins/build/docs/artifacts.md#作者请求与内置实现)。

`plugins.<名字>.dev` 只影响交付。例如 `review: {module: ./review/jr.yaml, dev: true}` 默认排除该绑定。要随制品交付，在[构建或打包请求](../../plugins/build/docs/artifacts.md#从源码构建或制包)中显式选入。

`dev: true` 不改变安装、锁定、调用或可见范围。允许缺包需另行声明。

### 可选包依赖

仅 `package` 绑定可写 `optional: true`，例如 `extra: {package: "@example/extra", optional: true}`。它允许确实未安装的包按[可选回调](../../plugins/actions/docs/binding.md#可选回调缺包时)处理。

是否允许跳过安装由 `package.json` 的 `optionalDependencies` 另行声明，见[插件包的交付条件](../../plugins/build/docs/package.md#让消费方选择是否安装回调插件)。

- 绑定方须在自己的 `package.json` 声明直接依赖。JR 查它的 `node_modules`，也认 pnpm 虚拟仓同一依赖单元为它准备的同级链接。下游的同名包不能替代。
- 未声明依赖、断链、包身份不符或安装损坏仍报错。缺席绑定保留名称，不转向同名本地动作。
- 直接调用和挂载命令仍须找到实现；托管接入须能固定绑定身份。独立命令另按[构建时的回调选择](../../plugins/build/docs/composition.md#选择可选回调的交付方式)交付。

## 服务与部署

| 字段 | 谁使用 | 填写约定 |
| --- | --- | --- |
| `exports.triggers` | 服务的自动触发机制 | 规则名 → [触发条件和请求](../../plugins/service/docs/operations/events.md#选择触发条件)。声明本身不启动任务 |
| `exports.services` | 接入项目的服务实例 | 入口名 → [选用的动作和规则](#声明服务入口) |
| `defaultService` | 接入时省略 `entry` 的部署方 | 公开服务入口名。未设默认值时须选入口，与默认命令和动作无关 |
| `deployment` | 发起调用的本地环境 | 当前动作名 → `{action, instance?, version?}`。省略绑定时按动作声明本地执行或拒绝调用，见[绑定与授权](invocation.md#将原命令绑定到实例) |

### 声明服务入口

每个服务入口用 `actions` 列出至少一个本项目公开动作，可用 `triggers` 选择本项目公开规则。两份名单各自不重复。规则请求用到的动作，包括嵌套动作和回调，都要列入该入口的 `actions`。

在[监测项目](../../examples/monitor/jr.yaml)根目录用 [`global-jr inspect --in .`](../../plugins/manager/docs/query.md#读取展开后的清单) 核对服务入口：`manual` 只选 `check`，默认的 `watch` 还选了 `notify` 和规则 `low`。

实际开放范围由管理员在受信实例上[预览并核准接入](../../plugins/service/docs/operations/attachments.md#接入监测项目试跑余额提醒)，再从[服务状态](../../plugins/service/docs/operations/management.md#检查目标服务)核对。

## 构建与交付

| 字段 | 谁使用 | 填写约定 |
| --- | --- | --- |
| `name`、`version`、`description` | 入口查询与 [JR 发行](../../plugins/build/docs/artifacts.md#构建与发布) | 项目名、版本字符串和用途。源码运行可省略，名称默认取目录名，版本默认 `local`。发行用精确版本；[插件包](../../plugins/build/docs/package.md)另由 `package.json` 指定包名和版本 |
| `runtime` | 安装发行依赖、构建和执行入口 | 可选，填写[所需 JR 宿主的精确版本](#核对-jr-宿主版本)，如 `runtime: 0.3.0` |
| `buildRuntime` | 构建独立命令 | 公开命令树名 → [运行时与启动参数](../../plugins/build/docs/standalone.md#运行时与启动参数)。一般命令树可用默认运行时 |
| `buildWorkers` | 构建子进程入口 | 内部入口名 → [本地 JS/TS 模块](../../plugins/build/docs/standalone.md#随命令交付子进程入口) |
| `resources` | 构建与打包 | [列出文件、映射路径或生成资源](../../plugins/build/docs/resources.md) |
| `deliveryPortable` | 目录交付 | 只有确认满足[可移植条件](../../plugins/delivery/docs/directory.md#作者如何声明可移植性)后才声明 `true`，同时核对随包的 JR 和依赖 |

## 核对 JR 宿主版本

`version` 是项目版本；`runtime` 约束执行该项目的 JR，省略时本层不限版本。命令宿主看 [`global-jr check` 的 `jr`](../../plugins/launcher/README.md#检查运行环境)，服务端加载动作时以服务进程的 JR 为准。

- **查询**：宿主版本未知或不匹配时，仍可[按项目查要求](../../plugins/manager/docs/query.md#按项目核对宿主要求)。读取时校验要求格式，未选依赖的 `runtime` 写成 `^0.3.0` 等范围也会导致读锁失败。
- **执行**：核对使用方、选中路径上的挂载或转导项目及最终提供方。只要其中一层声明了要求，宿主版本就必须已知且与每项要求完全相同，包括预发行和构建标识。否则在加载对应模块前停止。
- **构建**：内置 `build` 和[交付 JR 入口的 `pack`](../../plugins/build/docs/package.md) 用执行构建的 JR 核对作者项目的要求。
- **安装 JR 发行依赖**：检查使用方和本次要安装的整棵发行依赖树。[按锁恢复](../../plugins/install/docs/releases.md#按锁恢复)所有依赖时，检查范围可能比运行一个入口更广。

## 编写入口示例

插件和各入口用自己的 `description` 写用途和影响选择的限制，用 `examples` 给出调用样本。动作和脚本的路径简写可改成带 `module` 的对象。共用内容时，[引用同一份声明](#复用声明)。

| 入口 | 一份样本表示什么 |
| --- | --- |
| 动作 | 一次输入。要传一个数组，写 `examples: [[1, 2]]`。`input`、`expected` 仍是业务字段，验收条件另存 |
| 命令树 | [当前节点的参数对象或指路文本](../../plugins/cli/README.md#给命令写帮助和示例)，子命令单独声明 |
| 脚本 | 作者约定的用法，如 `examples: [{args: [profiles]}]`。脚本自行解析，JR 只展示 |

[查公开入口](exports.md#查公开入口)核对样本。示例中提到的请求、配置和模块要另随 [`resources`](../../plugins/build/docs/resources.md) 交付。

### 示例的展示顺序

插件样本随插件详情展示。各入口只展示自己声明的样本。

- 详情优先列 `examples`，`[]` 表示明确没有样本。动作只写 `example` 时，整个值算一项，数组也不拆开。
- 详情中的 `example` 优先取显式单数，否则取复数首项。动作文本中的 `{name}` 只在单数中替换。命令示例的兼容写法和帮助模板见 [CLI](../../plugins/cli/README.md#给命令写帮助和示例)。

## 复用声明

对照[笔记清单](../../examples/command-tree/jr.yaml)，在清单目录运行 [`global-jr inspect --in .`](../../plugins/manager/docs/query.md#读取展开后的清单)：

- `title: $/defs/titles` 等价于 `title: {$ref: '#/defs/titles'}`。展开后 `title` 是整组子命令。
- `count <text>` 和动作 `count` 都用 `$merge` 引入 `$/defs/countSamples`，共用用途说明和两份输入样本。`call: $count` 仍选择动作。

展开声明时，`$ref` 和 `$merge` 都须独占对象。`$merge` 接收非空数组，按顺序合并声明对象，后项可改写前项的字段。涉及[整组命令挂载](commands.md#选择挂载范围)时，还要检查最终命令名冲突。

在声明位置，`$/` 开头的文档内路径可作为整个字段值，不在说明文字和示例数据中插值。常用位置有：

- 绑定和导出：`plugins`、`exports.actions`、`exports.cli` 的表项。
- 命令：`commands`、`options` 的表项和 `call` 的值。
- 构建：`buildRuntime`、`buildWorkers` 的表项。

[请求里的引用与合并](../../plugins/dsl/docs/requests.md#引用与合并)只取当前请求的数据，不支持清单的 `$/` 简写。

| 字段值 | 何时解释 |
| --- | --- |
| `version: ./package.json#/version` | 展开时取同目录包清单的版本。清单不会自动继承包元数据 |
| `schema: ./contracts.yaml#/request` 或 `schema: $/defs/request` | 展开时取整个契约；内部的 `$ref` 由 [JSON Schema](../../plugins/actions/docs/contracts.md#复用-schema) 解释 |
| `schema: ./request.yaml` | 展开时保留路径，绑定动作时才读整份契约 |
| `module: ./text.mjs#count` | 加载模块时选择具名函数，`#count` 不是数据指针 |

数据引用只读项目内的 JSON 或 YAML，以清单目录为界，安装包以包根为界。越界、经过根内符号链接、缺少字段或循环都报错。要用[相邻项目](exports.md#从另一份清单调用动作)，直接绑定它的清单。

相对路径跟随声明文件。例如 `./parts/action.yaml#/send` 中的 `./send.mjs` 指向 `parts/send.mjs`，`$/defs/text` 取同一份 `action.yaml` 的定义。

外置命令片段里的模块也相对片段定位；[挂载引用](commands.md#选择挂载范围)如 `book#cli/view.ts` 则按依赖别名和命令名解析。
