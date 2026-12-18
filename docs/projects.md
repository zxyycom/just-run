# 用 jr.yaml 声明项目

[笔记项目](../examples/command-tree/jr.yaml)把 `notes` 声明为命令，把 `count` 声明为动作。写清单时先决定[公开哪些入口](#路径与可见性)，再按需要[复用声明](#复用声明)、[引用其他项目](#本地项目)或[挂载命令树](#组合已有命令)。要从工具读取项目声明，直接[查看展开后的 JSON](#读取展开后的清单)。

## 项目清单

`jr.yaml` 声明工具有哪些入口、依赖谁。本地执行时，`jr` 使用从当前工作目录向上找到的第一份清单。模块、请求文件、Schema 和本地依赖的相对路径都以声明它们的文件为基准。命令行传入的请求文件路径则相对工作目录。文件格式见 [YAML 与 JSON](request-syntax.md#文件格式)。

| 字段 | 何时写 | 值与作用 |
| --- | --- | --- |
| `exports.cli` | 公开命令 | 根命令名 → [命令树](../plugins/cli/README.md)、[Node 脚本](#已有命令)或 [YAML 请求](#yaml-命令的终端输出)。也可直接写[带参数的签名](../plugins/cli/README.md#路径与别名) → 调用目标 |
| `defaultCli` | 指定项目的默认命令树 | 填写本项目 `exports.cli` 中已导出的[结构化命令树名称](#指定项目默认命令树)，如 `tools` |
| `defaultAction` | 指定[默认动作](#包依赖与默认动作) | 填公开动作名。使用方可以直接按依赖别名调用 |
| `exports.actions` | 公开动作 | 动作名 → 模块、具名函数、组合请求或本地[原生命令](plugins.md#原生命令)。例如 `sum: ./math.mjs#add` 供 `$sum` 调用。约束写在[动作声明](plugins.md#模块与声明)中 |
| `examples` | 提供[调用样本](#查公开入口) | 在项目、动作或命令节点上写数组。动作写业务输入，命令写参数对象，纯分组可写指路文本 |
| `exports.triggers` | 提供[自动触发规则](hosting.md#自动触发) | 规则名 → `{objects, when, request}`。由服务入口或服务配置选用，声明本身不启动任务 |
| `exports.services`、`defaultService` | 为托管选择一组公开动作与规则 | 服务入口名 → `{actions: [动作名], triggers: [规则名]}`。至少一个本项目公开动作，规则可省略，两份名单各自不重复。见[声明与接入](#声明服务入口) |
| `plugins` | 声明运行依赖 | 别名 → 动作声明、项目清单地址、[直接包依赖](#包依赖与默认动作)或[发行项目名](installation.md#在本地项目中按名称声明依赖)。用 `别名.公开名` 引用依赖项目的公开入口 |
| `defs` | 复用声明 | 供[本地复用](#复用声明)的具名片段；依赖方还可按路径[挂载源码命令](#组合已有命令) |
| 顶层 `commands`、`devPlugins` | 提供作者命令 | `commands` 把命令名映射到[请求文件](plugins.md#项目入口)。执行作者命令时还可用 `devPlugins` 声明的开发依赖。两者都不作为公开入口交付 |
| `buildRuntime` | 为命令树指定运行时、启动参数或输出名 | 已导出的命令树名称 → 本地运行时路径或 `{module, start?, options?, file?}`，见[运行时与启动参数](distribution.md#运行时与启动参数) |
| `buildWorkers` | 命令需自行启动子进程 | [内部入口名 → 本地 JS/TS 模块](distribution.md#随命令交付子进程入口) |
| `resources` | 随版本交付文件 | [列出文件、读取路径映射或在构建时生成资源](distribution.md#随项目交付资源) |
| `name`、`version`、`description` | 发布 JR 发行版 | 项目名、精确版本字符串和用途。源码运行可省略，名称默认取目录名，版本默认 `local`。[插件包](distribution.md#交付可组合的插件包)的包名和版本由 `package.json` 提供 |
| `runtime` | 限定 Just Run 版本 | 可选，要求与运行中的 Just Run 版本精确匹配；与工具自身的 `version` 分开 |
| `limits` | 多次调用争用资源 | 额度名 → 共享上限。动作声明初始占用 `uses`，请求可再限制[本批额度](request-syntax.md#调度) |

[Just Run 根清单](../jr.yaml)中，`exports.cli.jr` 和 `exports.cli.global-jr` 引用同一棵命令树，两个 `buildRuntime` 表项通过 `defs.runtime.file` [共用一个输出文件](distribution.md#输出文件与入口选择)。`defaultCli: jr` 指定默认入口。顶层 `commands.build` 则指定在这个项目中执行 `global-jr build` 时使用的[构建请求](distribution.md#构建与发布)。

### 路径与可见性

在 `plugins` 下，`.yaml` 或 `.yml` 路径指向依赖项目的清单；在 `exports.cli` 或 `exports.actions` 下，它指向要执行的组合请求。

`exports` 决定对外提供什么，不授予服务访问权。省略它时，`plugins` 绑定的动作和引入的公开入口会按别名向外提供。多层引用逐层加前缀，例如 `$left.member.mark`。

一旦声明 `exports`（即使只写了 `triggers`），`plugin list --project .` 只列出显式导出的命令和动作。本项目仍可使用 `plugins` 绑定的动作或[挂载依赖的命令](#组合已有命令)。

入口名和别名不能为空、带首尾空白、以 `$` 开头或使用保留名 `ref`、`merge`。命令和动作可以同名，同一作用域内同类入口的最终名称不能冲突。

### 声明服务入口

例如[监测项目](../examples/monitor/jr.yaml)在 `exports.services` 中提供两种选择：`manual: {actions: [check]}` 只开放检查，`watch: {actions: [check, notify], triggers: [low]}` 还启用提醒。动作取自 `exports.actions`，规则取自 `exports.triggers`。顶层 `defaultService: watch` 只在接入时省略 `entry` 才生效，不改变 `defaultCli` 或 `defaultAction`。

在提供方根目录用 [`global-jr project inspect`](#读取展开后的清单) 查声明。入口中的规则只能使用该入口选中的动作，嵌套动作和回调也要列入 `actions`。部署方在选定的实例上[预览并确认接入](attachments.md#试跑余额提醒)，再用 [`global-jr service manage inspect`](hosting.md#管理服务) 查实际启用的动作和规则。

## 指定项目默认命令树

要让 `jr` 直接接收某棵命令树的参数，把它的导出名写在清单顶层的 `defaultCli`。例如，在空目录中放入以下 `jr.yaml` 和从笔记项目复制的 [text.mjs](../examples/command-tree/text.mjs)：

```yaml
defaultCli: tools
exports:
  cli:
    tools:
      commands:
        format <text> [--upper]: ./text.mjs#format
```

运行 `jr format "Quick start" --upper` 输出 `QUICK START`，`jr --help` 显示 `tools` 这棵树的帮助。`defaultCli` 必须指向本项目已导出的结构化命令树，不能填脚本路径、YAML 请求或未导出的 `defs` 片段。

省略 `defaultCli` 时，按命令名调用：上例要写 `jr tools format "Quick start" --upper`。即使把导出名改为 `jr`，它也只是普通命令，调用时写 `jr jr format "Quick start" --upper`。

## 读取展开后的清单

`global-jr project inspect [file]` 只读一份本地清单。省略 `file` 时，从工作目录向上找最近的 `jr.yaml`。也可传文件路径，或用 `--project <目录>` 指定该目录下的 `jr.yaml`，两者不能并用。相对路径从工作目录解析。在含 `examples/` 的[工作目录](../examples/README.md)中运行：

```sh
global-jr project inspect examples/command-tree/jr.yaml
```

标准输出是[笔记清单](../examples/command-tree/jr.yaml)展开后的 JSON，顶层没有 `defs`。`exports.cli.notes.commands.title` 包含整组命令，`exports.actions.count.module` 仍是 `./text.mjs#count`，相对清单所在目录解析。

执行 `inspect` 会展开清单及其引用的数据文件，不加载业务模块。要看公开入口，在项目根用 [`global-jr plugin list --project .`](../plugins/README.md#选择查询范围)；要校验受信项目中的具体请求，用 [`global-jr preview`](how-it-works.md#从请求得到结果)，预览会加载模块。

## 复用声明

清单不会自动继承包元数据。把引用写成整个字段值，用 `global-jr project inspect` 核对展开结果。说明文字里的路径不插值。

| 写在清单里的值 | 由谁解释 |
| --- | --- |
| `version: ./package.json#/version` | 清单读取器取出同目录包清单的版本字段 |
| `schema: ./contracts.yaml#/request` 或 `schema: $/defs/request` | 清单读取器取出整个契约；契约内的 `$ref` 交给 [JSON Schema](plugins.md#复用-schema) |
| `schema: ./request.yaml` | `inspect` 保留文件路径，绑定动作时才读入整份 Schema |
| `module: ./text.mjs#count` | 模块加载器选择具名函数；`#count` 不是数据指针 |

数据引用相对声明它的文件定位，只读项目内的 JSON 或 YAML，安装包以包根为界。例如 `./parts/action.yaml#/send` 里的 `./send.mjs` 指向 `parts/send.mjs`，其中的 `$/defs/text` 取同一份 `action.yaml` 的定义。越界、经过符号链接、缺失字段或循环都会报错。要引用[相邻项目](#本地项目)，用清单路径而不是跨目录取字段。

清单的声明位置可以写 `$/` 开头的文档内路径，例如 `plugins`、`exports.actions`、`exports.cli`、`buildRuntime`、`buildWorkers` 的表项、命令树中的 `commands`、`options` 表项和 `call`。在[笔记清单](../examples/command-tree/jr.yaml)中：

- `title: $/defs/titles` 等价于 `title: {$ref: '#/defs/titles'}`，展开后得到一组子命令。
- `count <text>` 的 `call: $count` 选择动作 `count`。该命令与动作都通过 `$merge` 引入 `$/defs/countSamples`，共用两份输入。即使 `defs` 里有同名的 `count`，`$/defs/count` 取的是片段，`$count` 仍指向动作。

要复用分组并改写摘要，把 `title: $/defs/titles` 换成下面的表项。合并后保留 `titles.commands`：

```yaml
title:
  $merge:
    - $/defs/titles
    - {description: 处理笔记标题}
```

[请求](request-syntax.md#引用与合并)也能用 `$ref` 和 `$merge`，但不支持清单的 `$/` 简写和跨文件取值。命令帮助里的 `{cli}` 和 `{name}` 由 [CLI 展示时替换](../plugins/cli/README.md#给命令写帮助和示例)。

## 已有命令

若已有脚本用 `node main.mjs hello` 启动，在同级 `jr.yaml` 中声明命令名：

```yaml
exports:
  cli:
    greet: ./main.mjs
```

试跑时，在空目录里创建这份清单，并在同级 `main.mjs` 写 `console.log("Hi " + process.argv[2]);`。运行：

```powershell
jr greet hello
```

这段脚本打印 `Hi hello`。`jr` 用 Node 启动入口并转交后续参数，保留原程序的输入输出和退出码。包括 `--help` 在内的参数由脚本自己解释。

### YAML 命令的终端输出

YAML 命令默认将返回值打印为一行 JSON。若要分别写两路输出和退出码，在 `exports.cli` 使用 `{module: ./command.yaml, output: terminal}`。结果必须提供字符串 `stdout`、`stderr` 和 0 到 255 的整数 `exitCode`；文本按原样写入。可用 [`cli.command`](../plugins/cli/README.md#在组合请求中解析参数) 从原始参数数组生成这个结果。

## 本地项目

把[笔记项目](../examples/command-tree/jr.yaml)的 `command-tree/` 目录复制到空工作目录。在它旁边新建 `app/` 作为使用方，在 `app/jr.yaml` 中给笔记项目取别名 `book`：

```yaml
plugins:
  book: ../command-tree/jr.yaml
```

在 `app/` 中用 `jr book.notes count "Quick start"` 调命令，或在请求里用 `run: {$book.count: {text: "Quick start"}}` 调动作。这里省略了 `exports`，所以两个入口都可见。需要固定版本时，改用[发行版依赖](installation.md#在本地项目中按名称声明依赖)。

## 包依赖与默认动作

如果 `stamp` 是使用方的直接包依赖，在 `plugins` 下写 `lib: {package: stamp}`。JR 读取该包根目录的 `jr.yaml`，不通过 Node 的 `main` 或 `exports` 查找。作用域包写成 `lib: {package: '@team/stamp'}`。版本约束放在使用方的 `package.json`，不写进 `package` 绑定。接入方法见[直接使用源码和包](installation.md#直接使用源码和包)。

例如提供方公开了 `echo`，使用方可以在请求中写 `run: {$lib.echo: {text: hello}}`，也可以把命令签名 `say <text>` 指向 `$lib.echo`。提供方在清单顶层指定 `defaultAction: echo` 后，两处都能把 `$lib.echo` 简写成 `$lib`。默认动作不改变命令名，也与模块的默认导出无关。

默认动作也适用于源码和 JR 发行依赖。提供方必须指定已公开的动作；此时使用方的 `lib` 也成为动作名，不能与已有动作重名。省略 `defaultAction` 时，即使只公开一个动作也要写具名入口。见[改用包后继续调用同一动作](../examples/README.md#从源码联调到插件包)。

## 组合已有命令

沿用[上例](#本地项目)的目录布局，把 `app/jr.yaml` 换成以下内容。`peek` 挂载公开命令树，`heading` 把原来的 `title` 分组换名挂载：

```yaml
plugins:
  book: ../command-tree/jr.yaml
exports:
  cli:
    docs:
      commands:
        peek: 'book#cli/notes'
        heading: 'book#/defs/titles'
```

在 `app/` 中查看两个挂载点的帮助：

```sh
jr docs peek title format --help=cli
jr docs heading format --help=cli
```

两条[命令行示例](../plugins/cli/README.md#给命令写帮助和示例)分别以 `jr docs peek title format` 和 `jr docs heading format` 开头，复制执行都输出 `QUICK START`。改用 `--help` 可看到相同的参数对象。`jr docs peek count "Quick start"` 仍调用笔记项目的 `$count`，模块和动作约束按原项目解析。

- `book#cli/notes` 取 `exports.cli` 中名为 `notes` 的完整命令树，保留签名、选项和所有子命令。从源码切到[插件包](distribution.md#交付可组合的插件包)时保留这个挂载点。只有脚本或制品路径的入口能直接运行，但没有可挂载的树。
- `book#/defs/titles` 按指针取依赖源码清单中的命令片段，不要求它单独导出。发行清单不提供源码定义，插件包转换时也可能已展开 `defs`。跨包复用请挂载公开命令树。
- 引入整组命令时，在 `commands` 下写 `$merge: [book#cli, other#cli]`，两个别名都要在 `plugins` 声明。命令冲突会报错，可改为逐项挂载并重命名。见[根清单](../jr.yaml)。

把挂载引用写在子命令名后。`call: $book.count` 只调用动作，不引入命令树。

## 查公开入口

在项目根用 [`global-jr plugin list --project .`](../plugins/README.md#选择查询范围) 找名称，再按[种类、依赖别名或命令路径](../plugins/README.md#读取查询结果)查详情。作者可在入口声明中写 `description`、`help` 和 `examples`。脚本和动作的路径简写可换成带 `module` 的对象。未写 `description` 时沿用项目说明。只有函数也能调用，不必为发现编造约束或示例。

在[笔记项目](../examples/command-tree/jr.yaml)目录查同一份输入：

```sh
global-jr plugin info count --project . --kind action
global-jr plugin info notes --project . --path count
jr notes count --help=cli
```

前两条的 `examples[0]` 都是 `{"text":"Quick start"}`，第三条将它显示为 `jr notes count "Quick start"`。执行该命令得到 `11`。在[使用方](#本地项目)用 `global-jr plugin info count --alias book --project .` 查询，动作名变为 `book.count`，输入不变。笔记项目声明了 `defaultAction: count`，所以使用方也可写 `run: {$book: {text: "Quick start"}}`。

- **动作**：数组里的每一项直接作为动作输入。要传一次数组，写 `examples: [[1, 2]]`。即使输入含 `input`、`expected`，它们仍是业务字段。验收条件和预期另存，不包装或改写样本。
- **命令树**：按[当前节点的参数规则](../plugins/cli/README.md#给命令写帮助和示例)写对象，纯分组可写指路文本。子命令单独查询，不把父级示例当成子命令的输入。
- **脚本**：可约定 `examples: [{args: [profiles]}]` 表示传给脚本的参数数组。脚本自行解析，JR 只展示。

**读取已有清单**：详情优先列 `examples`；动作只有 `example` 时，将它整体作为一项，数组也不拆开。兼容字段 `example` 优先取显式单数，否则取复数首项；动作文本的 `{name}` 只在这个兼容字段替换。根入口两字段都缺省才回退到项目，项目也没写则省略。`examples: []` 明确没有样本。命令树的文本与参数对象见[命令示例](../plugins/cli/README.md#给命令写帮助和示例)。

### 从查询结果替换回调

在笔记项目执行 `global-jr plugin info transform --kind action --project .`。读 `callbacks["/via"]`：接收字符串，也要返回字符串。用 `global-jr plugin list --project .` 找到 `upper`、`bracket`，再按同样方式查这两个动作的契约。把 `transform` 的 `examples[0]` 放到 `$transform` 下，另存为 `title.yaml`：

```yaml
run: {$transform: {text: " Quick start ", via: {$upper: {}}}}
```

用 `global-jr preview title.yaml` 核对 `input.via` 选中的动作。空对象是[回调占位](plugins.md#回调参数)，实际参数由 `transform` 在执行时提供。运行 `global-jr run title.yaml` 得到 `result: "QUICK START"`。只把 `$upper` 换成 `$bracket`，重新预览和执行得到 `"(Quick start)"`。

在[使用方](#本地项目)查 `global-jr plugin info transform --alias book --kind action --project .`。示例保留提供方的写法；使用方要同时绑定外层动作和回调，例如 `run: {$book.transform: {text: " Quick start ", via: {$book.bracket: {}}}}`。

## 直接绑定模块

只想临时试模块时，给本地 `preview` 或 `run` 传 `--config`，用指定配置替代项目查找。本地配置只含非空的 `plugins` 模块映射和可选的 `limits`，与项目选版参数 `--version` 互斥。`batch submit --config` 指定的是[服务配置](hosting.md#准备与连接)。

在[工作目录](../examples/README.md)按原布局复制 [`examples/local.yaml`](../examples/local.yaml) 和 `examples/plugins/` 后试跑：

```powershell
global-jr preview --config examples/local.yaml count hello
global-jr run --config examples/local.yaml count hello
```

预览显示 `count` 和 `hello`，运行返回 `[{"id":"default","result":5}]`。
