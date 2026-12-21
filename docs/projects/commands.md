# 配置项目命令

在[项目清单](create.md#项目清单)的 `exports.cli` 下选择入口。想保留脚本自己的参数和退出码，用[已有命令](#已有命令)；想让 JR 解析参数、生成帮助，用[命令树](../../plugins/cli/README.md)。已有公开命令树时，可以直接[换名挂载](#组合已有命令)。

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

把 `exports.cli` 下的命令名指向[组合请求](../plugins/binding.md#项目入口)，例如 `report: ./command.yaml`。请求用 `{$input: {}}` 取得命令名之后的字符串数组。

YAML 命令默认将返回值打印为一行 JSON。若要分别写两路输出和退出码，在 `exports.cli` 使用 `{module: ./command.yaml, output: terminal}`。结果必须提供字符串 `stdout`、`stderr` 和 0 到 255 的整数 `exitCode`；文本按原样写入。可用 [`cli.command`](../../plugins/cli/README.md#在组合请求中解析参数) 从原始参数数组生成这个结果。

## 指定项目默认命令树

要让 `jr` 直接接收某棵命令树的参数，把它的导出名写在清单顶层的 `defaultCli`。例如，在空目录中放入以下 `jr.yaml` 和从笔记项目复制的 [text.mjs](../../examples/command-tree/text.mjs)：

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

在空工作目录并排放置[完整的笔记项目](../../examples/command-tree/jr.yaml) `command-tree/` 和使用方 `app/`。在 `app/jr.yaml` 引用[本地项目](create.md#本地项目)并声明自己的命令树。`peek` 挂载公开命令树，`heading` 把原来的 `title` 分组换名挂载：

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

帮助里的两条[命令行示例](../../plugins/cli/README.md#给命令写帮助和示例)分别以 `jr docs peek title format` 和 `jr docs heading format` 开头，复制执行都输出 `QUICK START`。改用 `--help` 可看到相同的参数对象。`jr docs peek count "Quick start"` 仍调用笔记项目的 `$count`，模块和动作约束按原项目解析。

- `book#cli/notes` 取 `exports.cli` 中名为 `notes` 的完整命令树，保留签名、选项和所有子命令。从源码切到[插件包](../distribution/package.md#交付可组合的插件包)时保留这个挂载点。只有脚本或制品路径的入口能直接运行，但没有可挂载的树。
- `book#/defs/titles` 按指针取依赖源码清单中的命令片段，不要求它单独导出。发行清单不提供源码定义，插件包转换时也可能已展开 `defs`。跨包复用请挂载公开命令树。
- 引入整组命令时，在 `commands` 下写 `$merge: [book#cli, other#cli]`，两个别名都要在 `plugins` 声明。命令冲突会报错，可改为逐项挂载并重命名。见[根清单](../../jr.yaml)。

把挂载引用写在子命令名后。`call: $book.count` 只调用动作，不引入命令树。
