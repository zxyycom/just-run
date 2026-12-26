# 用命令树解析参数

要在没有 JR 或 Runtime 的环境中解析参数并直接调用函数，见[制作独立笔记命令](examples/command-tree/standalone.md)。

## 在 Node 中选源码入口

从同版 `@just-run/cli` 源码包按需导入：

- `/tree` 用命令树调用函数，`/terminal` 处理终端结果。这两个入口可以单独使用。
- `/target` 的 `commandTarget` 解析调用目标，需要 CLI 能导入 `@just-run/contracts`。调用 `runAction` 执行动作时才加载 `@just-run/execution`。

## 用清单声明命令行

在 `jr.yaml` 的 `exports.cli` 下写命令签名和调用目标，`jr` 就能解析参数、生成帮助并调用函数。签名可以直接调用模块函数。只有需要动作契约时才把命令接到动作。

示例假定已能运行 `jr` 和 `global-jr`。要单独构建 `cli.command` 动作，准备好 Bun，在插件源码目录执行 `global-jr build`。
`dist/` 包含 `command.mjs`、本页、[输入说明](docs/inputs.md)和笔记项目。

例如，在空目录放入随附的 [text.mjs](examples/command-tree/text.mjs)，同级新建 `jr.yaml`：

```yaml
exports:
  cli:
    title <text> [--upper]: ./text.mjs#format
```

在该目录执行 `jr title "Quick start" --upper`。`format` 收到 `{text: "Quick start", upper: true}`，终端输出 `QUICK START`。
用 `jr title --help` 查看用法。

- **组织命令**：[路径与别名](#路径与别名) · [签名与选项](#签名与选项)
- **对接函数**：[文件与标准输入](docs/inputs.md#用文件或标准输入调用动作) · [调用上下文](docs/inputs.md#读取调用上下文) · [调用目标与输出](#调用目标与输出)
- **已有参数处理逻辑**：函数可[接收原始参数](docs/inputs.md#转交原始参数)。已有 YAML 请求需要把参数数组转成对象时，用 [`cli.command` 动作](docs/inputs.md#在组合请求中解析参数)。

## 逐级查看帮助

将本页旁的 `examples/command-tree/` 复制到工作目录。进入副本，用随附的[笔记清单](examples/command-tree/jr.yaml)运行：

```sh
jr notes --help
jr notes title --help
jr notes title format --help
jr notes title format "Quick start" --upper
```

根帮助列出 `title` 和 `count`，`title` 帮助列出 `format`；最后一级显示参数和示例。单独传 `-h` 或 `--help` 不调用业务函数；有子命令的节点不带参数时也显示帮助。

最后一条调用 [`format`](examples/command-tree/text.mjs)，传入 `{text: "Quick start", upper: true}`，输出 `QUICK START`。

## 给命令写帮助和示例

`description` 写摘要，`help` 写详细说明。为可调用的节点写 `examples` 时，每个对象表示一次调用的输入。例如笔记项目的 `format <text> [--upper]`：

```yaml
examples:
  - {text: "Quick start", upper: true}
```

运行 `jr notes title format --help`，示例区直接显示输入：

```json
{"text":"Quick start","upper":true}
```

需要复制命令时，用 `jr notes title format --help=cli`。CLI 按签名把 `text` 放在位置参数上，把 `upper: true` 写成开关，再加上本次调用的入口：

```sh
jr notes title format "Quick start" --upper
```

若调用路径变成 `docs heading format`，`jr docs heading format --help=cli` 显示 `jr docs heading format "Quick start" --upper`。
两种帮助都不执行示例。

| 当前节点 | 示例写法 |
| --- | --- |
| [按签名解析](#签名与选项) | 按最终字段名和类型写对象。`--out-dir` 对应 `outDir`；有 `field` 时用指定的名字 |
| [转交原始参数](docs/inputs.md#转交原始参数) | `argv: true` 时对象只写 `args` 字符串数组，如 `examples: [{args: [inspect]}]` |
| 只有子命令的分组 | 用文本指向一次具体调用，例如在 `notes` 下写 `examples: ['{cli} count hello']` |

### 从公开声明读取示例

在笔记目录里，用 `show` 直接读取示例，无需解析帮助文本：

```sh
global-jr show notes --in . --path "title format"
global-jr show notes --in . --path count
```

第一条的 `examples` 含上面的对象，第二条有两项，与 `jr notes count --help` 一致。`--path` 只填根命令之后的词，多级路径用引号包成一个参数。

`global-jr show --in .` 列出公开入口的摘要。加上名称可读该入口的声明；帮助则展示当前命令的用法。

在 `help` 和文本示例中，`{cli}` 表示本次调用的完整路径，`{name}` 表示树根名或挂载点。`--help=cli` 只转换对象示例，对象里的占位符保留原文。

要让根分组示例随挂载改名，优先写 `'{cli} count hello'`。省略占位符时，普通文本示例按相对树根的参数处理；已写明入口的 `jr notes count hello` 按原文展示，不随挂载改名。

新清单用 `examples` 数组。
兼容旧命令树时，帮助优先列 `examples`，省略时显示 `example`；两处的参数对象都要通过签名校验。
旧命令节点的 `example` 若是字符串数组，按多条文本展示；动作的数组输入则是一份业务值。

## 路径与别名

`exports.cli` 的键可以是根命令名，也可以是带参数的签名。例如在笔记清单的 `notes` 同级添加 `"length <text>": $count`，
即可用 `jr length "Quick start"` 得到 `11`。
查询和挂载时用根命令名 `length`。

`alias` 和 `aliases` 只用于子命令。依赖别名在使用方的 `plugins` 声明。例如把笔记项目绑定为 `book`，在使用方根目录运行：

```sh
global-jr exec --in . --from book -- notes count --help=cli
global-jr exec --in . --from book -- notes count "  Notes  "
```

`--from book` 选择直接依赖，`--` 后的 `notes` 是它公开的根命令。帮助中的示例沿用这条调用路径，第二条输出 `5`。
要让使用方也提供整棵树，才在 `exports.cli` 下写 `length: book#cli/notes`；挂载后的帮助写 `jr length count --help=cli`。

下面是另一种写法：把笔记清单的 `exports.cli.notes` 整个值换成以下内容，保留 `exports.actions.count` 和 `text.mjs`：

```yaml
commands:
  "title format <text> [--upper]":
    alias: fmt
    call: ./text.mjs#format
    examples:
      - {text: "Quick start", upper: true}
  "count <text>": $count
```

- `title format` 和先写 `title`、再在它的 `commands` 里写 `format` 指向同一路径。相同前缀可合并；要给分组写帮助或公共选项，用子树。
  只有签名时可省掉外层 `commands`，与元数据同名的命令应放在 `commands` 内。
- 子命令的 `alias: fmt`（或 `aliases: [fmt]`）使 `jr notes title fmt Hi --upper` 也输出 `HI`。运行 `jr notes title fmt --help=cli` 时，示例保留 `fmt`。
  别名只替代这一层命令词，不能与同级名称或别名重复。
- 同一路径只能有一个调用签名。`commands` 里直接写 `"<text>": $count` 可为当前层提供默认签名。已匹配的字面子命令优先；要把同名词当输入，用 `--` 隔开。

## 签名与选项

先写字面命令词，再声明参数。以下是签名片段，调用时不输入尖括号、方括号或省略号。

| 声明 | 传给函数的值 |
| --- | --- |
| `<text>`、`[label]` | 必填、可选位置参数，都是字符串。省略 `[label]` 时没有该字段 |
| `<file...>`、`[tags...]` | 剩余位置参数组成字符串数组；前者至少一个，后者可为 `[]` |
| `[--upper]` | 布尔开关，传入时为 `true`；没有默认值且未传时省略该字段。示例要写 `upper: false`，须先把默认值设为 `false` |
| `--out-dir <path>`、`[--out-dir <path>]` | 必填、可选带值选项，默认是字符串。`<path>` 是帮助标签，字段名为 `outDir` |

必填位置参数在可选参数前，多值只能是最后一个。`--` 后的内容按位置参数读取：`jr notes count '--' --help` 将 `--help` 当作文本，输出 `6`。引号也让 PowerShell 函数转发 `--`。

带值选项可写 `--out-dir work` 或 `--out-dir=work`。值以 `-` 开头时用等号，例如 `--limit=-3`。分组选项可放在子命令前后，子命令专属选项放在选中后。

在分组或调用节点上用 `options` 指定类型、字段、说明和默认值。以下是选项声明片段：

```yaml
options:
  limit: {type: integer, field: count, default: 2, description: 最大数量}
  out-dir: string
  quiet: boolean
  verbose: boolean
exclusive: [quiet, verbose]
```

- 键名不带 `--`，`help` 保留。类型为 `string`、`integer`（安全整数）或 `boolean`。默认值须与类型一致。`--limit 3` 传入数字 `count: 3`，而位置参数 `<limit>` 收到的 `3` 仍是字符串。
- `options` 中的选项无需再写入签名。两处同名时，签名控制必填与否和帮助标签，`options` 给出类型等细节。有默认值时可由默认值满足必填要求。
- 位置名和选项名默认把 `-` 后的小写字母转为大写；`field` 可为选项指定其他字段名。最终字段不能重复。
- 分组选项向下传递；子级改变同名选项的类型或目标字段时，选项须放在子命令之后。
- `null` 移除继承的选项。例如 `settings list` 用 `profile: null` 移除 `settings` 的 `--profile`。默认签名的选项不传给兄弟命令。
- 每个选项只能传一次；`exclusive` 列出互斥的选项名，只计算显式传入的选项。子级的有效选项须包含互斥组中的所有名称。

例如 `catalog` 声明 `source: string`，子命令为 `info <name>`。以下写法都传入 `{source: "local", name: "x"}`；分组互斥规则合并检查前后的选项：

```sh
catalog --source local info x
catalog info x --source=local
```

## 用文件或标准输入调用动作

命令函数决定文件格式、路径基准和 `-` 的含义，见[读取文件与管道](docs/inputs.md#用文件或标准输入调用动作)。

## 读取调用上下文

本地命令可通过 `ctx.cli` 读取工作目录和标准输入，见[调用上下文](docs/inputs.md#读取调用上下文)。

## 转交原始参数

- 只保留首个位置参数后的输入：用 [`stopAtPositional: true`](docs/inputs.md#从首个位置参数起保留原文)。
- 由函数自行解析：用 [`argv: true`](docs/inputs.md#转交原始参数) 接收尚未消费的参数。

## 调用目标与输出

签名的值可以直接写目标，也可用 `call` 配合说明和选项。清单先展开局部引用，如 `title: $/defs/titles`；`$count` 始终指向动作，即便定义中也有 `count`。以下三种目标默认接收按签名解析的具名对象：

| 目标 | 调用方式 |
| --- | --- |
| `./text.mjs#format` | 相对清单定位 JS/TS 函数；省略 `#导出名` 时取默认导出 |
| `$count`、`$book.count` | 使用声明项目中的动作绑定，保留输入和结果约束 |
| `./command.yaml` | 运行组合请求，用 `{$input: {}}` 取得这个对象 |

要应用 `count` 的 Schema，目标写 `$count`。直接写 `./text.mjs#count` 只选择函数，不会按文件名查找动作契约。

默认原样输出字符串，其他结果输出一行 JSON；`output: json` 也把字符串编码为 JSON。
`output: terminal` 接收字符串 `stdout`、`stderr` 和 0 到 255 的整数 `exitCode`。分组的 `output` 可由子级覆盖。

参数错误退出 `2`；目标抛错、动作校验失败或终端结果无效退出 `1`，诊断写入标准错误。
