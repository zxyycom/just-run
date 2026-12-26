# 跨清单组合命令

只想运行依赖的原命令，用 [Manager 的 `exec`](../../plugins/manager/docs/query.md#调用直接依赖的命令)，无需修改 `exports`。要让自己的项目提供命令，在 `jr.yaml` 的 `exports.cli` 选择要公开的名称和调用方式。

| 要保留什么 | 怎么声明 |
| --- | --- |
| 只用依赖的动作，自己定参数 | 写[命令签名](../../plugins/cli/README.md#签名与选项)，目标用 `$别名.动作名` |
| 沿用依赖的参数、帮助和子命令 | [挂载命令树](#组合已有命令)，也可以把几棵树放进同一分组 |
| 省去调用时的根命令名 | 在本层[指定默认命令树](#指定默认命令树) |
| 原样接收命令名后的参数 | 直接公开[已有脚本](#已有命令)或 [YAML 请求](#yaml-命令的终端输出) |

## 组合已有命令

按[示例说明](../../examples/README.md)准备 `jr`、`global-jr` 和完整的[笔记项目](../../examples/command-tree/jr.yaml)副本 `examples/command-tree/`。在它旁边新建 `examples/app/`，或沿用[调用笔记动作](exports.md#从另一份清单调用动作)的使用方。

在 `app/jr.yaml` 中把笔记工具绑定为 `book`，用三种方式组合它的入口。已有 `plugins` 时只补 `exports`，不要重复写键：

```yaml
plugins:
  book: ../command-tree/jr.yaml
exports:
  cli:
    title-length <text>: $book.count
    docs:
      commands:
        peek: 'book#cli/notes'
        heading: 'book#/defs/titles'
```

进入 `app/`，确认依赖受信，先比较两条计数命令：

```sh
global-jr show --in .
jr title-length "Quick start"
jr docs peek count "Quick start"
```

公开列表里只有 `title-length` 和 `docs` 两个根命令。两次计数都输出 `11`，但声明参数的位置不同：

- `title-length <text>` 是使用方的新签名。它把 `{text: "Quick start"}` 交给 `$book.count`，不依赖笔记工具的命令行写法。
- `peek` 挂载了提供方的整棵 `notes` 树。子命令 `count <text>`、内部的 `$count` 和动作契约都来自笔记项目。改挂载名不会改写内部绑定，也不会把动作公开给下游。

再比较整棵树和只挂载标题分组的 `heading`：

```sh
jr docs peek title format --help=cli
jr docs heading format --help=cli
jr docs peek title format "Quick start" --upper
jr docs heading format "Quick start" --upper
```

[命令帮助](../../plugins/cli/README.md#给命令写帮助和示例)用同一份参数对象生成两条不同路径的命令行。改用 `--help` 可看原对象。两条 `format` 都调用笔记项目的 `./text.mjs#format`，输出 `QUICK START`。

### 选择挂载范围

- **公开命令树**：`book#cli/notes` 按导出名取树，不写签名。要直接改挂成根命令，在 `exports.cli` 下写 `length: book#cli/notes`，调用写 `jr length count "Quick start"`。下游只需知道[新导出名](../../examples/README.md#再给书目工具提供命令)。
- **源码片段**：`book#/defs/titles` 从依赖清单的 `defs` 取分组，不要求单独导出。这里的别名避免以 `.json`、`.yaml` 或 `.yml` 结尾，否则会按[数据文件引用](manifest.md#复用声明)读取。
- **整组命令**：在 `commands` 下写 `$merge: [book#cli, other#cli]`，两个别名都要在 `plugins` 声明。遇到重名不会自动覆盖，改为逐项挂载到不同名字下。

把挂载引用直接写成命令的值，不能放进 `call`。要按新名字查设置，还要区分[根命令和子命令挂载](../../plugins/settings/docs/development.md#在另一个项目改挂命令)。

**交付给别人挂载**时，提供源码或[保留公开命令树的插件包](../../plugins/build/docs/package.md#交付可组合的插件包)。包内的 `defs` 可能已展开，发行清单也不提供源码定义。脚本和独立制品可以运行，但即使能[查询制品里的子命令](../../plugins/manager/docs/query.md#查询交付的命令和来源)，也不能把它当成命令树挂载。

## 指定默认命令树

在上例的 `app/jr.yaml` 顶层加上 `defaultCli: docs`。留在 `app/`，运行：

```sh
jr --help
jr heading format "Quick start" --upper
```

`jr` 现在把整串参数交给 `docs`。帮助列出 `peek` 和 `heading`，第二条输出 `QUICK START`。同级的 `title-length` 仍是公开名，但不会自动成为 `docs` 的子命令。要从本目录按各自的根命令名调用，省略 `defaultCli`。

`defaultCli` 必须指向本层 `exports.cli` 公开的结构化命令树，不能指向脚本、直接声明的 YAML 请求或未导出的 `defs` 片段。导出名叫 `jr` 也不会自动成为默认命令；没有 `defaultCli` 时要写 `jr jr …`。

## 已有命令

已有脚本用 `node main.mjs hello` 启动时，可将脚本路径直接写在根命令名下。试跑时，在另一个空目录的 `main.mjs` 中写 `console.log("Hi " + process.argv[2]);`，同级新建 `jr.yaml`：

```yaml
exports:
  cli:
    greet: ./main.mjs
```

运行 `jr greet hello` 输出 `Hi hello`。JR 用 Node 启动脚本，保留标准流和退出码。包括 `--help` 在内的参数由脚本自己解释。要向函数转交原始参数并保留命令树的帮助，改用 [`argv: true`](../../plugins/cli/docs/inputs.md#转交原始参数)。

### YAML 命令的终端输出

要把[组合请求](../../plugins/actions/docs/binding.md#项目入口)当成命令，在上例的 `exports.cli` 下、与 `greet` 同级加一行 `report: ./command.yaml`。在同一目录新建 `command.yaml`：

```yaml
run: {$input: {}}
```

执行 `jr report hello world`，输出 `["hello","world"]`。直接声明请求时，`$input` 取得命令名之后的字符串数组。若把声明改成 `report <text>: ./command.yaml`，再运行 `jr report hello`，请求收到的就是按签名解析的对象，输出 `{"text":"hello"}`。

直接声明的 YAML 命令默认将返回值打印为一行 JSON。若要控制终端输出，用 `report: {module: ./command.yaml, output: terminal}`，同时换成能返回字符串 `stdout`、`stderr` 和 0 到 255 的整数 `exitCode` 的请求。文本按原样写入。见[用 `cli.command` 解析原始参数并生成终端结果](../../plugins/cli/docs/inputs.md#在组合请求中解析参数)。
