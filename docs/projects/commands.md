# 配置项目命令

只想运行依赖的命令，直接[按别名调用](#调用直接依赖的命令)。要给本项目提供命令，在[项目清单](create.md#项目清单)的 `exports.cli` 声明[已有脚本](#已有命令)、[命令树](../../plugins/cli/README.md)或[挂载点](#组合已有命令)。

## 调用直接依赖的命令

在[使用方](create.md#本地项目)根目录执行。先用 `global-jr deps --in .` 核对别名 `book`，再查它的公开命令并运行：

```sh
global-jr show --in . --from book --kind cli
global-jr exec --in . --from book -- notes count --help=cli
global-jr exec --in . --from book -- notes count "  Notes  "
```

`--in` 选择使用方目录，`--from` 必填，只接受该使用方的直接依赖别名。`--` 后先写提供方公开的根命令名 `notes`，即使它是 `defaultCli` 也不能省略。

`exec` 的选项放在根命令名前。分隔符 `--` 可省略；命令名后的 `--help`、`--in`、后续的 `--` 和空字符串等参数原样交给目标命令。工作目录不变，保留输出和退出码。上例最后一条输出 `5`。

省略 `--in` 时，`global-jr exec` 选择[全局环境](../installation/start.md#调用全局工具)。指定的项目、别名或命令找不到时直接报错，不改查同名全局工具。

要[试用另一版发行依赖](../../plugins/install/releases.md#临时试用)，在 `--from` 前加 `--in . --version 2.0.0`，版本不带别名前缀。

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

这段脚本打印 `Hi hello`。`jr` 用 Node 启动入口并转交后续参数，保留原程序的输入输出和退出码。包括 `--help` 在内的参数由脚本自己解释。若要向函数转交原始参数并保留 JR 的帮助，用 [`argv: true`](../../plugins/cli/inputs.md#转交原始参数)。

### YAML 命令的终端输出

要把[组合请求](../../plugins/actions/binding.md#项目入口)当成命令，可在上例的 `exports.cli` 下、与 `greet` 同级加一行 `report: ./command.yaml`。在同一目录新建 `command.yaml`：

```yaml
run: {$input: {}}
```

执行 `jr report hello world`，输出 `["hello","world"]`。`$input` 在这里取得的是命令名之后的字符串数组。

YAML 命令默认将返回值打印为一行 JSON。若要分别写标准输出、标准错误和退出码，把 `report` 的值换成 `{module: ./command.yaml, output: terminal}`。

此时也要换掉上面返回数组的请求。结果必须提供字符串 `stdout`、`stderr` 和 0 到 255 的整数 `exitCode`；文本按原样写入。可用 [`cli.command`](../../plugins/cli/inputs.md#在组合请求中解析参数) 从原始参数数组生成这个结果。

## 指定项目默认命令树

要让 `jr` 直接接收某棵命令树的参数，把它的导出名写在清单顶层的 `defaultCli`。例如，在空目录中放入以下 `jr.yaml` 和从完整笔记项目复制的 [text.mjs](../../examples/command-tree/text.mjs)（含 `format`，仅有计数函数的最小示例不够）：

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

## 组合已有命令

若要向下游提供命令，按需要选择 `exports.cli` 的写法：

- **只提供计数**：`title-length <text>: $book.count` 自定签名，把参数对象交给动作。调用写 `jr title-length "Quick start"`。
- **保留整棵树**：`length: book#cli/notes` 沿用笔记项目的参数、帮助和子命令。调用写 `jr length count "Quick start"`。下游只需知道[编辑器公开的名字](../../examples/README.md#再给书目工具提供命令)。
- **组合到同一分组下**：如下例，把两处入口挂到 `docs` 下。

沿用[本地项目](create.md#本地项目)的布局：`examples/command-tree/` 是完整的笔记项目，`examples/app/` 是使用方。在 `app/jr.yaml` 写入以下内容。已有 `plugins` 时只补 `exports`，不要重复写键：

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

在 `app/` 中先查看两个挂载点的帮助，再执行帮助里的示例：

```sh
jr docs peek title format --help=cli
jr docs heading format --help=cli
jr docs peek title format "Quick start" --upper
jr docs heading format "Quick start" --upper
jr docs peek count "Quick start"
```

[帮助中的示例](../../plugins/cli/README.md#给命令写帮助和示例)从参数对象生成挂载后的命令行。两条 `format` 都输出 `QUICK START`，最后一条输出 `11`。改用 `--help` 可查看参数对象。

命令内部的 `$count`、模块和动作约束仍按笔记项目解析。需要按新名称查询设置时，先区分[根命令和子命令挂载](../../plugins/settings/development.md#在另一个项目改挂命令)。

**选哪种引用？**

- `book#cli/notes` 取 `exports.cli` 中名为 `notes` 的完整命令树，保留签名、选项和所有子命令。从源码切到[插件包](../../plugins/build/package.md#交付可组合的插件包)时保留这个挂载点。脚本或制品路径可以直接运行，但没有可挂载的树。
- `book#/defs/titles` 按指针取依赖源码清单中的命令片段，不要求它单独导出。发行清单不提供源码定义，插件包转换时也可能已展开 `defs`。跨包复用请挂载公开命令树。
  用 `#/defs/` 时，别名避免以 `.json`、`.yaml` 或 `.yml` 结尾，否则会按[数据文件引用](manifest.md#复用声明)读取。
- 引入整组命令时，在 `commands` 下写 `$merge: [book#cli, other#cli]`，两个别名都要在 `plugins` 声明。命令冲突会报错，可改为逐项挂载并重命名。例如要在同一棵树中保留两个同名子命令，可将它们分别放在 `peek` 和 `otherDocs` 两个分组下。
