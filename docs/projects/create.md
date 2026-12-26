# 用 jr.yaml 公开命令和动作

先[准备两个命令](../installation/start.md#运行-jr)。下面把一个函数公开成动作，再给它配一条终端命令。已有项目时，可直接[查公开入口](#查公开入口)，或[从另一个项目调用](#本地项目)。

## 项目清单

在空目录新建 `text.mjs`，写一个去掉首尾空白再计数的函数：

```js
export function count({text}) {
  return Array.from(text.trim()).length;
}
```

在同一目录新建 `jr.yaml`。`exports.actions` 公开动作，`./text.mjs#count` 指向刚写的函数。`exports.cli` 声明命令，`call: $count` 把解析出的参数交给这个动作：

```yaml
exports:
  actions:
    count: ./text.mjs#count
  cli:
    notes:
      commands:
        count <text>: {call: $count}
```

在同一目录新建 `count.yaml`，直接给动作传入对象：

```yaml
run: {$count: {text: "  Notes  "}}
```

预览也会加载模块，只在受信项目中操作。在该目录检查输入，再对照两种调用的结果：

```sh
global-jr preview count.yaml
global-jr run count.yaml
jr notes count "  Notes  "
```

预览首项的 `input.text` 仍是 `"  Notes  "`。运行请求得到 `[{"id":"default","result":5}]`，命令直接打印 `5`。两次都由函数去掉空白。要限制输入或结果类型，给函数加上[动作声明](../../plugins/actions/binding.md#模块与声明)。

只需动作时可以省去 `cli`。只需命令时可以把 `call` 改成 `./text.mjs#count`，直接调用函数，省去 `actions`。已有脚本想保留自己的参数时，见[配置项目命令](commands.md)。其他字段按用途查[清单字段](manifest.md)。

### 路径与可见性

`jr` 默认从工作目录向上找最近的 `jr.yaml`。模块、请求、Schema 和本地依赖的相对路径以声明它们的文件为准。命令行给出的请求文件名相对工作目录，`preview` 和 `run` 指定 [`--in`](../execution/overview.md#从目录找到入口) 只改变动作来源。
清单使用 [YAML 文件格式](../../plugins/dsl/requests.md#文件格式)。

在 `plugins` 下，`.yaml` 或 `.yml` 路径指向依赖项目的清单；在 `exports.cli` 或 `exports.actions` 下，它指向要执行的组合请求。

`plugins` 给本项目绑定模块或直接依赖。`exports` 决定其他项目能通过本项目用什么。**省略 `exports` 与写 `exports: {}` 相同**：本项目能[按别名查询和调用依赖](#本地项目)，但不转导它的命令或动作。

`global-jr show --in .` 只列出本项目在 `exports.cli` 和 `exports.actions` 中公开的入口。默认命令和默认动作也只能选本层公开的入口。

每一层都要自己选择公开范围。[挂载命令树](commands.md#组合已有命令)不会一并公开它使用的动作。

公开是复用约定，不是访问控制。有源码的使用方仍可自行引用模块或[源码片段](commands.md#组合已有命令)，但要承担路径变化的风险。服务访问另需授权。

入口名和别名不能为空、带首尾空白、以 `$` 开头或使用保留名 `ref`、`merge`。命令和动作可以同名，同一作用域内同类入口的最终名称不能冲突。

## 读取展开后的清单

接下来改用[完整的笔记项目](../../examples/command-tree/jr.yaml)，它比上面的最小项目多了 `defs`、输入示例和回调。按[示例说明](../../examples/README.md)复制整个 `examples/command-tree/`，在含 `examples/` 的工作目录运行：

```sh
global-jr inspect examples/command-tree/jr.yaml
```

`inspect` 只读清单和引用的数据文件，不导入业务模块。标准输出是展开后的 JSON，顶层没有 `defs`。`inspect` 也会检查未用定义的展开错误。

在本例中，`exports.cli.notes.commands.title` 包含整组命令，`exports.actions.count.module` 仍是 `./text.mjs#count`，相对清单所在目录解析。

省略文件名时，JR 从工作目录向上找最近的 `jr.yaml`。也可以改用 `global-jr inspect --in examples/command-tree`，只查指定目录下的 `jr.yaml`。
路径相对工作目录；文件名与 `--in` 二选一。

## 查公开入口

进入[完整笔记项目](../../examples/command-tree/jr.yaml)的副本 `examples/command-tree/`。先用 `show` 找名称，再按[种类、依赖别名或命令路径](../../plugins/manager/query.md#读取查询结果)查详情。查询只读声明，不执行示例。

```sh
global-jr show --in .
global-jr show count --in . --kind action
global-jr show notes --in . --path count
jr notes count --help=cli
```

两次点名查询的 `examples[0]` 都是 `{"text":"Quick start"}`，`--help=cli` 将它显示为 `jr notes count "Quick start"`。运行这条命令得到 `11`。

查询动作时，`examples` 的每一项都是一次输入；查询命令时，按[节点的参数规则](../../plugins/cli/README.md#给命令写帮助和示例)解读。作者可让命令和动作[共用示例](manifest.md#复用声明)；数组输入、脚本参数和旧版 `example` 的读法见[编写入口示例](manifest.md#编写入口示例)。

### 从查询结果替换回调

留在 `examples/command-tree/`。从上一步的列表中选 `transform`，查看它允许替换哪一步，再检查候选动作：

```sh
global-jr show transform --kind action --in .
global-jr show upper --kind action --in .
global-jr show bracket --kind action --in .
```

`callbacks["/via"]` 要求回调接收字符串并返回字符串。`upper` 和 `bracket` 的 `schema`、`resultSchema` 都符合要求。把 `transform` 的 `examples[0]` 放在 `$transform` 下，另存为 `title.yaml`：

```yaml
run: {$transform: {text: " Quick start ", via: {$upper: {}}}}
```

```sh
global-jr preview title.yaml
global-jr run title.yaml
```

预览首项的 `input.via` 是 `{"$upper":{}}`。空对象是[回调占位](../../plugins/actions/binding.md#回调参数)；运行时 `transform` 把去掉首尾空白的字符串交给 `upper`，得到 `"QUICK START"`。只把 `$upper` 换成 `$bracket`，再预览并运行，结果变为 `"(Quick start)"`。

## 本地项目

在[完整笔记项目](../../examples/command-tree/jr.yaml)的副本 `examples/command-tree/` 旁新建 `examples/app/`。在 `examples/app/jr.yaml` 中给笔记项目取别名 `book`：

```yaml
plugins:
  book: ../command-tree/jr.yaml
```

进入 `examples/app/`，对照本项目的公开列表和直接依赖的入口：

```sh
global-jr show --in .
global-jr show count --from book --kind action --in .
global-jr exec --in . --from book -- notes count --help=cli
global-jr exec --in . --from book -- notes count "  Notes  "
```

列表是 `[]`，点名查询却能找到 `name: book.count`。帮助给出从 `app/` 调用的命令行，最后一条输出 `5`。`--from book` 选直接依赖，`--` 后的 `notes` 是它公开的根命令，不会生成 `jr book.notes`。

将下面的请求保存为 `app/` 下的 `count.yaml`，执行 `global-jr run count.yaml`，应得到 `[{"id":"default","result":5}]`：

```yaml
run: {$book.count: {text: "  Notes  "}}
```

提供方指定了 `defaultAction: count`，把 `$book.count` 换成 `$book` 结果不变。其他项目只绑定 `app` 时，不能沿这条绑定访问 `book`。要向它们提供命令，再[选择公开的范围和名称](commands.md#组合已有命令)。

**复用带回调的示例**。在 `app/` 执行 `global-jr show transform --from book --kind action --in .`。

返回的动作名是 `book.transform`，但 `examples` 仍用提供方的写法。要选笔记项目的 `bracket`，把外层动作和回调都加上 `book.` 前缀。

在 `app/` 保存以下 `title.yaml`，运行 `global-jr run title.yaml` 得到 `"(Quick start)"`：

```yaml
run: {$book.transform: {text: " Quick start ", via: {$book.bracket: {}}}}
```

如果只改了外层动作，预览会报 `$bracket` 未绑定：JR 在当前项目解析这个名字。若改用自己写的回调，填本项目的动作名，见[编辑器如何复用整理步骤](../../examples/README.md#把新写的一步留给别人)。

## 包依赖与默认动作

在 `plugins` 下绑定使用方的[直接包依赖](../../plugins/install/dependencies.md#直接使用源码和包)，例如 `lib: {package: stamp}` 或 `lib: {package: '@team/stamp'}`。版本约束放在使用方的 `package.json`。

JR 读取包根的 `jr.yaml`，不经 Node 的 `main` 或 `exports`。例如提供方公开了 `echo`：

- 请求可写 `run: {$lib.echo: {text: hello}}`，命令签名 `say <text>` 也可指向 `$lib.echo`。
- 提供方在清单顶层指定 `defaultAction: echo` 后，两处都可把 `$lib.echo` 简写成 `$lib`。这不改变命令名，也与模块的默认导出无关。

默认动作也适用于源码和 JR 发行依赖。提供方必须指定已公开的动作；此时使用方的 `lib` 也成为动作名，不能与已有动作重名。省略 `defaultAction` 时，即使只公开一个动作也要写具名入口。见[改用包后继续调用同一动作](../../examples/plugin-package.md#从源码联调到插件包)。

## 直接绑定模块

只想临时试模块时，给本地 `preview` 或 `run` 传 `--config`，用指定配置替代项目查找。本地配置只含非空的 `plugins` 模块映射和可选的 `limits`。

此时不能同时用 `--in`、`--global`、`--version` 或 `--submit`。`batch submit --config` 指定的是[服务配置](../../plugins/service/hosting/batches.md#准备与连接)。

回到含 `examples/` 的[工作目录](../../examples/README.md)，按原布局准备 [`examples/local.yaml`](../../examples/local.yaml) 和 `examples/plugins/`，确认模块受信后试跑：

```powershell
global-jr preview --config examples/local.yaml count hello
global-jr run --config examples/local.yaml count hello
```

这份配置的 `count` 接收字符串，不是笔记项目中接收对象的函数。预览显示 `count` 和 `hello`，运行返回 `[{"id":"default","result":5}]`。
