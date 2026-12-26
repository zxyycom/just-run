# 用 jr.yaml 公开命令和动作

写 `jr.yaml` 时，先决定调用方要传什么。请求要传一个值、取回一个结果，就公开动作；终端用户要输入命令，就公开命令。两种入口可以共用一个函数。

只想临时运行模块时，可直接[用本地配置绑定](../../plugins/local/README.md#直接绑定模块)。

下面用 [`jr` 和 `global-jr`](tools.md#运行-jr) 试跑。已有清单时，可直接[查公开入口](#查公开入口)、[从另一份清单调用动作](#从另一份清单调用动作)或[组合命令](commands.md)。

## 给计数函数声明入口

在空的项目目录新建 `text.mjs`，写一个去掉首尾空白再计数的函数：

```js
export function count({text}) {
  return Array.from(text.trim()).length;
}
```

在同一目录新建 `jr.yaml`。`exports.actions` 把具名函数 `count` 公开成同名动作。`exports.cli` 声明命令树，`count <text>` 把命令行参数解析成对象，`call: $count` 将对象交给这个动作：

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

在该目录先查公开名，再比较两种调用。**从预览开始就会加载模块，只在受信项目中操作。**

```sh
global-jr show --in .
global-jr preview count.yaml
global-jr run count.yaml
jr notes count "  Notes  "
```

- 公开列表里有动作 `count` 和根命令 `notes`。`notes count` 是子命令，不是另一个根入口。
- 预览首项的 `input.text` 仍是 `"  Notes  "`。运行请求得到 `[{"id":"default","result":5}]`，命令直接打印 `5`。两次都由函数去掉空白。

**只公开一个入口时**，按调用方选择：

- 只供请求调用：省略 `exports.cli`。要限制输入或结果类型，补上[动作契约](../../plugins/actions/docs/binding.md#模块与声明)。
- 只供终端调用：将 `call` 改成 `./text.mjs#count`，省略 `exports.actions`。直接调用函数不会套用同名动作的契约。要保留契约而不公开动作，把 `count` 的绑定移到顶层 `plugins`，继续用 `call: $count`。

已有脚本要保留自己的参数，见[已有命令](commands.md#已有命令)。要接入设置、服务或构建，按[消费方查清单字段](manifest.md)。

## 路径与可见性

在本地项目中，`jr` 从工作目录向上找最近的 `jr.yaml`。清单按 [YAML 文件格式](../../plugins/dsl/docs/requests.md#文件格式)读取。模块、请求、Schema 和本地依赖的相对路径以[声明它们的文件](manifest.md#复用声明)为准；命令行给出的请求文件名相对工作目录，见[从目录找到入口](invocation.md#从目录找到入口)。

同一个 `.yaml` 或 `.yml` 路径，放在不同位置有不同含义：

| 位置 | 当前项目怎样使用 | 其他项目通过这份清单能用什么 |
| --- | --- | --- |
| `plugins.book` | 读作直接依赖的清单，[按别名调用](#从另一份清单调用动作) | 不自动公开依赖的入口 |
| `exports.actions.report` | 把[组合请求](../../plugins/actions/docs/binding.md#项目入口)当作动作，接收调用者的输入 | 动作 `report` |
| `exports.cli.report` | 把请求当作[命令](commands.md#yaml-命令的终端输出)，接收命令名后的参数数组 | 命令 `report` |

`plugins` 也能绑定内部模块。**省略 `exports` 与写 `exports: {}` 相同**：本层没有公开入口。每一层都要自己选择公开范围，[挂载命令树](commands.md#组合已有命令)不会一并公开它使用的动作。默认命令和默认动作也只能选本层公开的入口。

动作名、根命令名和绑定别名不能为空、带首尾空白、以 `$` 开头或使用保留名 `ref`、`merge`。命令和动作可以同名，同一作用域内同类入口的最终名称不能冲突。

公开是复用约定，不是访问控制。有源码的使用方仍可自行引用模块或[源码片段](commands.md#组合已有命令)，但要承担路径变化的风险。服务访问另需授权。

## 查公开入口

接下来改用[完整笔记项目](../../examples/command-tree/jr.yaml)，它比上面的最小示例多了 `defs`、输入示例和回调。按[示例说明](../../examples/README.md)复制整个 `examples/command-tree/`，进入副本。比较[展开后的清单](../../plugins/manager/docs/query.md#读取展开后的清单)、[公开入口](../../plugins/manager/docs/query.md#读取查询结果)和命令帮助：

```sh
global-jr inspect --in .
global-jr show --in .
global-jr show count --in . --kind action
global-jr show notes --in . --path count
jr notes count --help=cli
```

1. `inspect` 的 `exports.cli.notes.commands.title` 已是整组子命令，`count <text>` 的 `call` 仍是 `$count`。展开声明没有调用动作。
2. 从 `show` 的列表找到动作 `count` 和命令 `notes`。两次点名查询的 `examples[0]` 都是 `{"text":"Quick start"}`，因为它们[共用输入示例](manifest.md#复用声明)。
3. 动作可以直接接收这个对象。命令帮助按[节点的参数规则](../../plugins/cli/README.md#给命令写帮助和示例)把它显示为 `jr notes count "Quick start"`。确认副本受信后运行，得到 `11`。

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

预览首项的 `input.via` 是 `{"$upper":{}}`。空对象是[回调占位](../../plugins/actions/docs/binding.md#回调参数)；运行时 `transform` 把去掉首尾空白的字符串交给 `upper`，得到 `"QUICK START"`。只把 `$upper` 换成 `$bracket`，再预览并运行，结果变为 `"(Quick start)"`。

## 从另一份清单调用动作

在[完整笔记项目](../../examples/command-tree/jr.yaml)的副本 `examples/command-tree/` 旁新建 `examples/app/`。在 `examples/app/jr.yaml` 中给笔记项目取别名 `book`：

```yaml
plugins:
  book: ../command-tree/jr.yaml
```

进入 `examples/app/`，对照本项目的公开列表和直接依赖的动作：

```sh
global-jr show --in .
global-jr show count --from book --kind action --in .
```

列表是 `[]`，点名查询却能找到 `name: book.count`。`book` 是 `app` 给依赖取的名字，`count` 是笔记清单公开的动作名。

将下面的请求保存为 `app/` 下的 `count.yaml`，执行 `global-jr run count.yaml`，应得到 `[{"id":"default","result":5}]`：

```yaml
run: {$book.count: {text: "  Notes  "}}
```

提供方指定了 `defaultAction: count`，把 `$book.count` 换成 `$book` 结果不变。其他项目只绑定 `app` 时，不能沿这条绑定访问 `book`。要运行笔记工具的命令，可[直接按别名执行](../../plugins/manager/docs/query.md#调用直接依赖的命令)；要向下游提供命令，再[选择公开的范围和名称](commands.md#组合已有命令)。

**复用带回调的示例**。在 `app/` 执行 `global-jr show transform --from book --kind action --in .`。

返回的动作名是 `book.transform`，但 `examples` 仍用提供方的写法。要选笔记项目的 `bracket`，把外层动作和回调都加上 `book.` 前缀。

在 `app/` 保存以下 `title.yaml`，运行 `global-jr run title.yaml` 得到 `"(Quick start)"`：

```yaml
run: {$book.transform: {text: " Quick start ", via: {$book.bracket: {}}}}
```

如果只改了外层动作，预览会报 `$bracket` 未绑定：JR 在当前项目解析这个名字。若改用自己写的回调，填本项目的动作名，见[编辑器如何复用整理步骤](../../examples/README.md#把新写的一步留给别人)。

## 包依赖与默认动作

在 `plugins` 下绑定使用方的[直接包依赖](../../plugins/install/docs/dependencies.md#直接使用源码和包)，例如 `lib: {package: stamp}` 或 `lib: {package: '@team/stamp'}`。版本约束放在使用方的 `package.json`。

JR 读取包根的 `jr.yaml`，不经 Node 的 `main` 或 `exports`。例如提供方公开了 `echo`：

- 请求可写 `run: {$lib.echo: {text: hello}}`，命令签名 `say <text>` 也可指向 `$lib.echo`。
- 提供方在清单顶层指定 `defaultAction: echo` 后，两处都可把 `$lib.echo` 简写成 `$lib`。这不改变命令名，也与模块的默认导出无关。

默认动作也适用于源码和 JR 发行依赖。提供方必须指定已公开的动作；此时使用方的 `lib` 也成为动作名，不能与已有动作重名。省略 `defaultAction` 时，即使只公开一个动作也要写具名入口。见[改用包后继续调用同一动作](../../examples/plugin-package.md#从源码联调到插件包)。
