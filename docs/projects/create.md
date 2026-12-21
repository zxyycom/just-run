# 用 jr.yaml 声明项目

在 `jr.yaml` 里用 `exports.actions` 公开能被请求调用的动作，用 `exports.cli` 提供终端命令。两种入口可以共用一个函数。下面先用[笔记项目](../../examples/command-tree/jr.yaml)核对输入和结果，再把它接入另一个项目。

| 要做什么 | 从这里开始 |
| --- | --- |
| 新建项目或检查字段 | [项目清单](#项目清单) · [清单字段](manifest.md) · [复用声明](manifest.md#复用声明) |
| 提供终端命令 | [已有脚本](commands.md#已有命令) · [默认命令树](commands.md#指定项目默认命令树) · [挂载其他项目的命令](commands.md#组合已有命令) |
| 选动作并调用 | [查公开入口](#查公开入口) · [替换回调](#从查询结果替换回调) · [编写请求](../execution/requests.md) |
| 接入依赖或临时试用 | [本地项目](#本地项目) · [包依赖与默认动作](#包依赖与默认动作) · [直接绑定模块](#直接绑定模块) |
| 交给服务执行或限制用量 | [声明服务入口](manifest.md#声明服务入口) · [把项目动作绑定到实例](../execution/overview.md#将原命令绑定到实例) · [调度](../execution/requests.md#调度) |

## 项目清单

要从零开始，在空目录复制 [text.mjs](../../examples/command-tree/text.mjs)，在同级新建 `jr.yaml`：

```yaml
exports:
  actions:
    count: ./text.mjs#count
  cli:
    notes:
      commands:
        count <text>: {call: $count}
```

在这个目录执行 `jr notes count "Quick start"`，输出 `11`。命令把参数解析为 `{text: "Quick start"}`，再调用 `$count`。也可以把 `run: {$count: {text: "Quick start"}}` 保存为 `count.yaml`，运行 `global-jr run count.yaml` 得到 `[{"id":"default","result":11}]`。要校验输入和结果，给函数加上[动作声明](../plugins/binding.md#模块与声明)。

### 路径与可见性

`jr` 默认从工作目录向上找最近的 `jr.yaml`。模块、请求、Schema 和本地依赖的相对路径以声明它们的文件为准。命令行给出的请求文件名相对工作目录，指定 [`--project`](../execution/overview.md#从目录找到入口) 只改变动作来源。清单使用 [YAML 文件格式](../execution/requests.md#文件格式)。

在 `plugins` 下，`.yaml` 或 `.yml` 路径指向依赖项目的清单；在 `exports.cli` 或 `exports.actions` 下，它指向要执行的组合请求。

`exports` 决定对外提供什么，不授予服务访问权。省略它时，`plugins` 绑定的动作和引入的公开入口会按别名向外提供。多层引用逐层加前缀，例如 `$left.member.mark`。

一旦声明 `exports`（即使只写了 `triggers`），`plugin list --project .` 只列出显式导出的命令和动作。本项目仍可使用 `plugins` 绑定的动作或[挂载依赖的命令](commands.md#组合已有命令)。

入口名和别名不能为空、带首尾空白、以 `$` 开头或使用保留名 `ref`、`merge`。命令和动作可以同名，同一作用域内同类入口的最终名称不能冲突。

## 读取展开后的清单

以下查询和回调示例使用[完整的笔记项目](../../examples/command-tree/jr.yaml)，含 `defs`、输入示例和多个动作。先按[示例说明](../../examples/README.md)准备工作目录，保留 `examples/command-tree/` 中的文件。

`global-jr project inspect [file]` 只读一份本地清单。省略 `file` 时，从工作目录向上找最近的 `jr.yaml`。也可传文件路径，或用 `--project <目录>` 指定该目录下的 `jr.yaml`，两者不能并用。相对路径从工作目录解析。从含 `examples/` 的工作目录运行：

```sh
global-jr project inspect examples/command-tree/jr.yaml
```

标准输出是展开后的 JSON，顶层没有 `defs`。`exports.cli.notes.commands.title` 包含整组命令，`exports.actions.count.module` 仍是 `./text.mjs#count`，相对清单所在目录解析。

执行 `inspect` 会展开清单及其引用的数据文件，不加载业务模块。要看公开入口，在项目根用 [`global-jr plugin list --project .`](../../plugins/README.md#选择查询范围)；要校验受信项目中的具体请求，用 [`global-jr preview`](../execution/overview.md#从请求得到结果)，预览会加载模块。

## 查公开入口

进入 `examples/command-tree/`，先用 `plugin list` 找名称，再按[种类、依赖别名或命令路径](../../plugins/README.md#读取查询结果)查详情。查询只读声明，不执行示例。

```sh
global-jr plugin list --project .
global-jr plugin info count --project . --kind action
global-jr plugin info notes --project . --path count
jr notes count --help=cli
```

两条 `plugin info` 的 `examples[0]` 都是 `{"text":"Quick start"}`，`--help=cli` 将它显示为 `jr notes count "Quick start"`。运行这条命令得到 `11`。作者可让命令和动作[共用示例](manifest.md#复用声明)；数组输入、脚本参数和旧版 `example` 的读法见[编写入口示例](manifest.md#编写入口示例)。

### 从查询结果替换回调

在完整的笔记项目执行 `global-jr plugin info transform --kind action --project .`。读 `callbacks["/via"]`：接收字符串，也要返回字符串。用 `global-jr plugin list --project .` 找到 `upper`、`bracket`，再按同样方式查这两个动作的契约。把 `transform` 的 `examples[0]` 放到 `$transform` 下，另存为 `title.yaml`：

```yaml
run: {$transform: {text: " Quick start ", via: {$upper: {}}}}
```

用 `global-jr preview title.yaml` 核对 `input.via` 选中的动作。空对象是[回调占位](../plugins/binding.md#回调参数)，实际参数由 `transform` 在执行时提供。运行 `global-jr run title.yaml` 得到 `result: "QUICK START"`。只把 `$upper` 换成 `$bracket`，重新预览和执行得到 `"(Quick start)"`。

在[使用方](#本地项目)的 `app/` 查 `global-jr plugin info transform --alias book --kind action --project .`。示例保留提供方的写法；使用方要同时绑定外层动作和回调，例如 `run: {$book.transform: {text: " Quick start ", via: {$book.bracket: {}}}}`。

## 本地项目

把[笔记项目](../../examples/command-tree/jr.yaml)的 `command-tree/` 目录复制到空工作目录。在它旁边新建 `app/` 作为使用方，在 `app/jr.yaml` 中给笔记项目取别名 `book`：

```yaml
plugins:
  book: ../command-tree/jr.yaml
```

在 `app/` 中执行 `jr book.notes count "Quick start"`，结果为 `11`。用 `global-jr plugin info count --alias book --project .` 查询，动作名变为 `book.count`，输入不变。请求写 `run: {$book.count: {text: "Quick start"}}`。提供方声明了 `defaultAction: count`，也可写 `run: {$book: {text: "Quick start"}}`。

这里省略了 `exports`，所以两个入口都可见。要用自己的命令名，[挂载笔记命令树](commands.md#组合已有命令)。需要固定版本时，改用[发行版依赖](../installation/releases.md#在本地项目中按名称声明依赖)。

## 包依赖与默认动作

如果 `stamp` 是使用方的直接包依赖，在 `plugins` 下写 `lib: {package: stamp}`。JR 读取该包根目录的 `jr.yaml`，不通过 Node 的 `main` 或 `exports` 查找。作用域包写成 `lib: {package: '@team/stamp'}`。版本约束放在使用方的 `package.json`，不写进 `package` 绑定。接入方法见[直接使用源码和包](../installation/dependencies.md#直接使用源码和包)。

例如提供方公开了 `echo`，使用方可以在请求中写 `run: {$lib.echo: {text: hello}}`，也可以把命令签名 `say <text>` 指向 `$lib.echo`。提供方在清单顶层指定 `defaultAction: echo` 后，两处都能把 `$lib.echo` 简写成 `$lib`。默认动作不改变命令名，也与模块的默认导出无关。

默认动作也适用于源码和 JR 发行依赖。提供方必须指定已公开的动作；此时使用方的 `lib` 也成为动作名，不能与已有动作重名。省略 `defaultAction` 时，即使只公开一个动作也要写具名入口。见[改用包后继续调用同一动作](../../examples/plugin-package.md#从源码联调到插件包)。

## 直接绑定模块

只想临时试模块时，给本地 `preview` 或 `run` 传 `--config`，用指定配置替代项目查找。本地配置只含非空的 `plugins` 模块映射和可选的 `limits`，不能同时用 `--project`、`--global`、`--version` 或 `--submit`。`batch submit --config` 指定的是[服务配置](../hosting/batches.md#准备与连接)。

在[工作目录](../../examples/README.md)按原布局准备 [`examples/local.yaml`](../../examples/local.yaml) 和 `examples/plugins/`，确认模块受信后试跑：

```powershell
global-jr preview --config examples/local.yaml count hello
global-jr run --config examples/local.yaml count hello
```

预览显示 `count` 和 `hello`，运行返回 `[{"id":"default","result":5}]`。
