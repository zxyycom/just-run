# 用清单声明命令行

在 `exports.cli` 下给根命令命名，写出子命令、参数和调用目标。要让 `jr` 直接使用其中一棵树，在清单顶层[指定 `defaultCli`](../../docs/projects/commands.md#指定项目默认命令树)。`jr` 自带这套解析能力，直接使用[笔记项目](../../examples/command-tree/jr.yaml)即可。自己解析参数的脚本仍可[直接声明路径](../../docs/projects/commands.md#已有命令)；要在组合请求里处理原始参数数组，见 [`cli.command` 动作](#在组合请求中解析参数)。

查声明：[路径与别名](#路径与别名) · [参数与选项](#签名与选项) · [文件与标准输入](#用文件或标准输入调用动作) · [调用上下文](#读取调用上下文) · [转交原始参数](#转交原始参数) · [调用目标与输出](#调用目标与输出)

## 逐级查看帮助

在 `examples/command-tree/` 中运行：

```sh
jr notes --help
jr notes title --help
jr notes title format --help
jr notes title format "Quick start" --upper
```

根帮助列出 `title` 和 `count`，`title` 帮助列出 `format`，最后一级显示参数、选项和示例。单独传 `-h` 或 `--help` 不调用业务函数；有子命令的节点不带参数时也显示帮助。最后一条命令才调用 [`format`](../../examples/command-tree/text.mjs)，传入 `{text: "Quick start", upper: true}`，输出 `QUICK START`。

## 给命令写帮助和示例

`description` 写摘要，`help` 写详细说明。为可调用的节点写 `examples` 时，每个对象表示一次调用的输入。例如[笔记项目](../../examples/command-tree/jr.yaml)的 `format <text> [--upper]`：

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

[改名挂载](../../docs/projects/commands.md#组合已有命令)后，`jr docs heading format --help=cli` 显示 `jr docs heading format "Quick start" --upper`。两种帮助都不执行示例。

| 当前节点 | 示例写法 |
| --- | --- |
| [按签名解析](#签名与选项) | 按最终字段名和类型写对象。`--out-dir` 对应 `outDir`；有 `field` 时用指定的名字 |
| [转交原始参数](#转交原始参数) | `argv: true` 时对象只写 `args` 字符串数组，如 `examples: [{args: [project, inspect]}]` |
| 只有子命令的分组 | 用文本指向一次具体调用，例如在 `notes` 下写 `examples: ['{cli} count hello']` |

在笔记目录里，不必解析帮助文本也能读到相同的数据：

```sh
global-jr plugin info notes --project . --path "title format"
global-jr plugin info notes --project . --path count
```

第一条的 `examples` 含上面的对象；第二条有两项，与 `jr notes count --help` 一致。`--path` 只填根命令之后的命令词，多级路径用引号包成一个参数。查[改名后的挂载点](../../docs/projects/commands.md#组合已有命令)时，在使用方运行 `global-jr plugin info docs --project . --path "heading format"`。返回的 `invocation` 是本次入口，`declaration` 指向提供方。

在 `help` 和文本示例中，`{cli}` 表示本次调用的完整路径，`{name}` 表示树根名或挂载点。省略占位符的文本示例按相对树根的参数处理。`--help=cli` 只转换对象示例，对象里的占位符保留原文。[直接启动的脚本](../../docs/projects/commands.md#已有命令)自行处理帮助参数。

新清单用 `examples` 数组。兼容旧命令树时，帮助优先列 `examples`，省略时显示 `example`；两处的参数对象都要通过签名校验。旧命令节点的 `example` 若是字符串数组，按多条文本展示；[动作的数组输入](../../docs/projects/create.md#查公开入口)则是一份业务值。

## 路径与别名

`exports.cli` 的键可以是根命令名，也可以是带参数的签名。例如在[笔记清单](../../examples/command-tree/jr.yaml)的 `notes` 同级添加 `"length <text>": $count`，即可用 `jr length "Quick start"` 得到 `11`。查询和挂载时用根命令名 `length`。

`alias` 和 `aliases` 只用于子命令。`book.notes` 中的 `book` 是[依赖别名](../../docs/projects/create.md#本地项目)。要把依赖的完整命令树挂到自己的 `commands` 下，用 [`book#cli/notes`](../../docs/projects/commands.md#组合已有命令)。

下面是另一种写法：把[示例清单](../../examples/command-tree/jr.yaml)的 `exports.cli.notes` 整个值换成以下内容，保留 `exports.actions.count` 和 `text.mjs`：

```yaml
commands:
  "title format <text> [--upper]":
    alias: fmt
    call: ./text.mjs#format
    examples:
      - {text: "Quick start", upper: true}
  "count <text>": $count
```

- `title format` 和先写 `title`、再在它的 `commands` 里写 `format` 指向同一路径。相同前缀可合并；要给分组写帮助或公共选项，用子树。只有签名时可省掉外层 `commands`，与元数据同名的命令应放在 `commands` 内。
- 子命令的 `alias: fmt`（或 `aliases: [fmt]`）使 `jr notes title fmt Hi --upper` 也输出 `HI`。运行 `jr notes title fmt --help=cli` 时，示例保留 `fmt`。别名只替代这一层命令词，不能与同级名称或别名重复。
- 同一路径只能有一个调用签名。`commands` 里直接写 `"<text>": $count` 可为当前层提供默认签名。已匹配的字面子命令优先；要把同名词当输入，用 `--` 隔开。

## 签名与选项

先写字面命令词，再声明参数。以下是签名片段，调用时不输入尖括号、方括号或省略号。

| 声明 | 传给函数的值 |
| --- | --- |
| `<text>`、`[label]` | 必填、可选位置参数，都是字符串。省略 `[label]` 时没有该字段 |
| `<file...>`、`[tags...]` | 剩余位置参数组成字符串数组；前者至少一个，后者可为 `[]` |
| `[--upper]` | 布尔开关，传入时为 `true`；没有默认值且未传时省略该字段。示例要写 `upper: false`，须先把默认值设为 `false` |
| `--out-dir <path>`、`[--out-dir <path>]` | 必填、可选带值选项，默认是字符串。`<path>` 是帮助标签，字段名为 `outDir` |

必填位置参数在可选参数前，多值只能是最后一个位置参数。`--` 后的内容都按位置参数读取，例如 `jr notes count '--' --help` 将 `--help` 当作文本，输出 `6`。引号让 PowerShell 函数也能把 `--` 传给命令。带值选项可写 `--out-dir work` 或 `--out-dir=work`。分组选项可放在子命令前后；只属于某个子命令的选项放在选中该命令后。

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
- `options` 中的选项无需再写入签名。两处同名时，签名控制必填与否和帮助标签，`options` 给出类型等细节。有默认值时可由默认值满足必填要求。位置名和选项名默认把 `-` 后的小写字母转为大写；`field` 可为选项指定其他字段名。最终字段不能重复。
- 分组的选项向下传递。子级重定义同名选项并改变类型或目标字段时，选项须放在子命令之后。设为 `null` 可移除继承的选项，例如 [`project inspect`](../just-run/project/jr.yaml) 用 `source: null` 限定只读本地文件。默认签名自己的选项不传给兄弟命令。
- 每个选项只能传一次；`exclusive` 列出互斥的选项名，只计算显式传入的选项。子级的有效选项须包含互斥组中的所有名称。

例如，分组 `catalog` 声明了 `source: string`，子命令为 `info <name>`。写 `catalog --source local info x` 或 `catalog info x --source=local` 都传入 `{source: "local", name: "x"}`。分组的互斥规则也会合并检查子命令前后的选项。

## 用文件或标准输入调用动作

命令树按签名绑定参数。运行 `jr inspect files.json --profile work` 时，函数收到 `{manifest: "files.json", profile: "work"}`。由函数决定文件格式、路径基准和同名字段的处理方式。帮助和示例校验只用参数值。

在空目录创建 `jr.yaml`：

```yaml
exports:
  cli:
    "inspect <manifest> [--profile <name>]":
      call: ./inspect.mjs
      help: 传 JSON 文件路径，或用 - 从标准输入读取
      examples: [{manifest: files.json, profile: work}]
```

在同目录创建 `inspect.mjs`。这个命令约定 `-` 表示标准输入，其他字符串是路径。示例适用于小型受信 JSON：

```js
import { createReadStream } from "node:fs";
import { resolve } from "node:path";
import { json } from "node:stream/consumers";

export default async function inspect({ manifest, profile }, { cli }) {
  const stream = manifest === "-" ? cli.stdin() : createReadStream(resolve(cli.cwd, manifest));
  return { manifest: await json(stream), profile: profile ?? null };
}
```

把 `{"profile":"inside"}` 保存为 `files.json`，分别从文件和管道读取：

```sh
jr inspect files.json --profile work
echo '{"profile":"inside"}' | jr inspect - --profile work
```

两种写法都输出 `{"manifest":{"profile":"inside"},"profile":"work"}`。文档和选项各自保留了 `profile`。

## 读取调用上下文

命令树直接执行本地 JS/TS 函数或本地 `$动作` 时，从第二个参数 `ctx` 的 `cli` 属性取调用环境。第一个参数和 `ctx.input` 只含业务输入。

| 字段 | 用途 |
| --- | --- |
| `cwd` | 调用时的绝对工作目录。用户从项目的子目录运行时，仍指该子目录 |
| `projectDir`（可选） | JR 选中的使用方项目目录。全局环境或直接运行独立文件时可缺省 |
| `commandDir`（可选） | 声明命令的清单目录，挂载后仍指提供方。独立制品中缺省；随模块交付的资源用 `import.meta.url` 定位 |
| `command` | 本次匹配的命令路径，保留所用入口和别名，如 `jr inspect` |
| `stdin()` | 调用时打开标准输入，返回可异步迭代的字节或文本流。一次命令只能领取一次 |

需要在普通请求、组合或远端复用动作时，把读取工作放在本地命令入口，再把数据交给动作。这些调用中的 `ctx.cli` 为 `undefined`。

## 从首个位置参数起保留原文

默认情况下，选项和帮助可以出现在位置参数之后。若后续输入本身可能是选项，在调用节点的 `call` 旁写 `stopAtPositional: true`：

```yaml
commands:
  "exec <target> [input...]":
    call: ./exec.mjs
    stopAtPositional: true
    options: {config: string}
```

- `exec --config local echo --help -1 -- --config` 传入 `{config: "local", target: "echo", input: ["--help", "-1", "--", "--config"]}`。带值选项的值不算位置参数。
- `exec --config=local -h` 显示本层帮助。首项前的未知选项或缺值仍报错。若首项本身以 `-` 开头，用 `exec -- --help`，此时 `target` 是 `"--help"`，`input` 是 `[]`。
- 位置参数数量仍按签名检查。无参命令拒绝多余参数。`stopAtPositional` 只作用于本次调用，不能和 `argv: true` 同用。

## 转交原始参数

已有函数自己处理参数时，在 `call` 旁写 `argv: true`。例如在空目录创建 `jr.yaml`：

```yaml
exports:
  cli:
    relay:
      call: ./relay.mjs
      argv: true
```

在同级 `relay.mjs` 写 `export default ({args}) => args;`。运行 `jr relay send --help` 输出 `["send","--help"]`，单独运行 `jr relay --help` 显示 `relay` 的帮助。

- 目标接收 `{args: [...]}`，数组保留未消费的参数及顺序，包括 `--`。此节点不能再声明位置参数或选项，也不能继承选项。
- 同层还有 `commands` 时，先用首个参数匹配子命令或别名；未匹配才交给本层的 `call`。例如 [Just Run 自己的命令树](../../jr.yaml)先匹配已挂载的命令，再将其余调用交给根动作。
- 若原脚本直接读 `process.argv`，用[脚本路径](../../docs/projects/commands.md#已有命令)；`exports.cli` 中直接写 YAML 路径时，组合请求收到的是数组，见 [`$input` 对照表](../../docs/plugins/binding.md#项目入口)。

## 调用目标与输出

签名的值可以直接写目标，也可用 `call` 配合说明和选项。清单先展开[局部引用](../../docs/projects/manifest.md#复用声明)，如 `title: $/defs/titles`；`$count` 始终指向动作，即便定义中也有 `count`。以下三种目标默认接收按签名解析的具名对象：

| 目标 | 调用方式 |
| --- | --- |
| `./text.mjs#format` | 相对清单定位 JS/TS 函数；省略 `#导出名` 时取默认导出 |
| `$count`、`$book.count` | 使用声明项目中的动作绑定，保留[输入和结果约束](../../docs/plugins/binding.md#模块与声明) |
| `./command.yaml` | 运行组合请求，用 `{$input: {}}` 取得这个对象 |

要应用 `count` 的 Schema，目标写 `$count`。直接写 `./text.mjs#count` 只选择函数，不会按文件名查找动作契约。

默认原样写出字符串，其他结果输出一行 JSON。`output: json` 也会把字符串编码为 JSON。`output: terminal` 接收 [`stdout`、`stderr` 和 `exitCode`](../../docs/projects/commands.md#yaml-命令的终端输出)。分组的 `output` 可由子级覆盖。参数错误退出 `2`；目标抛错、动作校验失败或终端结果无效退出 `1`，诊断写入标准错误。打包条件见[分发命令树](../../docs/distribution/build.md#分发命令树)。

## 在组合请求中解析参数

已有 YAML 命令直接接收参数数组时，可以引入 [`cli` 项目](jr.yaml)的 `command` 动作。把笔记示例的 [`text.mjs`](../../examples/command-tree/text.mjs) 复制到空工作目录。再从 JR 根目录复制整个 `plugins/cli/` 为工作目录下的 `cli/`。用完整安装版时，JR 根目录是 `global-jr check` 返回的 `readme` 所在目录。

在 `text.mjs` 同级创建 `jr.yaml`：

```yaml
plugins:
  cli: ./cli/jr.yaml
  format:
    module: ./text.mjs#format
    schema:
      type: object
      required: [text]
      properties: {text: {type: string}, upper: {type: boolean}}
exports:
  cli:
    title: {module: ./command.yaml, output: terminal}
```

在同级 `command.yaml` 中传入原始参数，`action` 指定接收解析结果的动作：

```yaml
run:
  $cli.command:
    name: title
    args: {$input: {}}
    positional: [text]
    options:
      upper: {type: boolean}
    action: {$format: {}}
```

运行 `jr title "Quick start" --upper`，应输出 `QUICK START`。`positional` 按顺序列出必填字段，`options` 的每项用对象声明，默认字段名与选项名相同。

`args` 是读取参数数组的普通槽位，`action` 是[回调参数](../../docs/plugins/binding.md#回调参数)。`{$format: {}}` 只指定目标。解析成功后，`cli.command` 才把 `{text: "Quick start", upper: true}` 交给 `format` 校验和处理。运行 `jr title --help` 会显示帮助，跳过回调。外层 `output: terminal` 负责写出结果或诊断并设置退出码。
