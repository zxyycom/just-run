# 跨清单组合命令

只运行依赖的原命令，用 [Manager 的 `exec`](../../plugins/manager/docs/query.md#调用直接依赖的命令)。要让自己的项目提供命令，在 `jr.yaml` 的 `exports.cli` 下选择入口：

| 使用方需要什么 | 声明方式 |
| --- | --- |
| 自己定参数，复用依赖的动作 | 写[命令签名](../../plugins/cli/README.md#签名与选项)，目标用 `$别名.动作名` |
| 沿用原参数、帮助和子命令 | [挂载命令树](#组合已有命令)，可改名或分组 |
| 直接输入某棵树的子命令 | 在本层[指定默认命令树](#指定默认命令树) |
| 原样接收命令名后的参数 | 直接公开[已有脚本](#已有命令)或 [YAML 请求](#yaml-命令的终端输出) |

## 组合已有命令

按[示例说明](../../examples/command-tree/README.md)准备 `jr`、`global-jr` 和完整的 `examples/command-tree/` 副本。在副本旁新建 `app/`，将以下内容保存为 `app/jr.yaml`。若已[绑定笔记项目为 `book`](exports.md#从另一份清单调用动作)，只补 `exports`：

```yaml
plugins:
  book: ../command-tree/jr.yaml
exports:
  cli:
    title-length <text>: $book.count
    docs:
      commands:
        peek: book#cli/notes
        heading: book#/defs/titles
```

进入 `app/`，确认依赖受信后运行：

```sh
global-jr show --in .
jr title-length "Quick start"
jr docs peek count "Quick start"
jr docs heading format "Quick start" --upper
```

公开列表只有 `title-length` 和 `docs` 两个根命令。对照[笔记清单](../../examples/command-tree/jr.yaml)看三次调用：

- `title-length` 用本项目的签名，把 `{text: "Quick start"}` 交给 `$book.count`，输出 `11`。
- `peek` 挂载整棵 `notes` 树。子命令 `count <text>` 和内部的 `$count` 都由笔记项目提供，同样输出 `11`，动作没有随命令公开。
- `heading` 只取标题分组。输出 `QUICK START`；用 `jr docs heading format --help=cli` 可核对[帮助中的调用路径](../../plugins/cli/README.md#给命令写帮助和示例)。

### 选择挂载范围

挂载要求直接依赖提供**结构化命令树**。把引用直接写成命令的值；`call` 选择[调用目标](../../plugins/cli/README.md#调用目标与输出)，不解析挂载。

| 需要的范围 | 引用与条件 |
| --- | --- |
| 一棵公开树 | `book#cli/notes` 用根命令名，不带签名。可挂在 `exports.cli` 下改为[下游使用的新名字](../../examples/command-tree/README.md#再给书目工具提供命令)，也可像 `peek` 那样挂为子命令 |
| 一个源码片段 | `book#/defs/titles` 要求依赖保留该定义，无需单独导出。这里的别名若以 `.json`、`.yaml` 或 `.yml` 结尾，会按[数据文件引用](manifest.md#复用声明)读取 |
| 整组公开树 | 在 `commands` 下写 `$merge: [book#cli, other#cli]`。两个别名都要绑定，所引入的命令都须可挂载；重名时逐项改名挂载 |

挂为根命令还是子命令，会影响[按命令名查设置](../../plugins/settings/docs/development.md#在另一个项目改挂命令)。

交给别人挂载时，提供源码或[保留公开树的插件包](../../plugins/build/docs/package.md)。包内可能已展开 `defs`，发行清单不提供源码片段。脚本和独立制品可以执行，但即使能[查到子命令](../../plugins/manager/docs/query.md#查询交付的命令和来源)，也不能重新挂载。

## 指定默认命令树

在上例的 `app/jr.yaml` 顶层加上 `defaultCli: docs`。留在 `app/`，运行：

```sh
jr --help
jr heading format "Quick start" --upper
```

`jr` 把整串参数交给 `docs`。帮助列出 `peek` 和 `heading`，第二条输出 `QUICK START`。

同级的 `title-length` 仍是公开名，但不是 `docs` 的子命令。要从本目录按各自的根命令名调用，省略 `defaultCli`。

默认入口必须是本层 `exports.cli` 公开的命令树。脚本、直接声明的 YAML 请求和未导出的 `defs` 片段都不能作为默认树。用 [`exec` 从另一项目调用](../../plugins/manager/docs/query.md#调用直接依赖的命令)时，仍须指定提供方的根命令名。

## 已有命令

已有 Node 脚本可直接公开为根命令。试跑时，在另一个空目录新建 `main.mjs`，写入 `console.log("Hi " + process.argv[2]);`。同级新建 `jr.yaml`：

```yaml
exports:
  cli:
    greet: ./main.mjs
```

在该目录执行 `jr greet hello`，输出 `Hi hello`。JR 用 Node 启动脚本，保留标准流和退出码。连 `--help` 也交给脚本，务必先确认实现受信。

若要把参数交给函数并保留命令树帮助，用 [`argv: true`](../../plugins/cli/docs/inputs.md#转交原始参数)。

### YAML 命令的终端输出

要把[组合请求](../../plugins/actions/docs/binding.md#项目入口)当成命令，在上例的 `exports.cli` 下与 `greet` 同级加一行 `report: ./command.yaml`。同目录新建 `command.yaml`：

```yaml
run: {$input: {}}
```

- 直接声明请求时，`jr report hello world` 输出 `["hello","world"]`，即命令名后的参数数组。默认把结果打印为一行 JSON。
- 改为 `report <text>: ./command.yaml` 后，`jr report hello` 输出 `{"text":"hello"}`。此时请求接收命令树按签名解析的对象，遵循[命令树输出规则](../../plugins/cli/README.md#调用目标与输出)。

要由请求控制标准流和退出码，用 `report: {module: ./command.yaml, output: terminal}`，并换成返回[终端结果](../../plugins/cli/README.md#调用目标与输出)的请求。完整示例见[在组合请求中解析参数](../../plugins/cli/docs/inputs.md#在组合请求中解析参数)。
