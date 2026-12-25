# 命令输入与原始参数

[声明命令行](README.md) · [签名与选项](README.md#签名与选项)

按命令需求选择读取文件、管道或转交原始参数；直接声明命令树时，参数按签名绑定。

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

在同级 `relay.mjs` 写 `export default ({args}) => args;`。运行 `jr relay send --help` 输出 `["send","--help"]`。

剩余参数只有 `-h`、`--help` 或 `--help=cli` 之一时，JR 显示本层帮助。例如 `jr relay --help=cli` 不调用函数，`jr relay -- --help` 则传入 `["--","--help"]`。

- 目标接收 `{args: [...]}`，数组保留未消费的参数及顺序，包括 `--`。此节点不能再声明位置参数或选项，也不能继承选项。
- 同层还有 `commands` 时，先用首个参数匹配子命令或别名；未匹配才交给本层的 `call`。例如 [Just Run 自己的命令树](../../jr.yaml)先匹配已挂载的命令，再将其余调用交给根动作。
- 若原脚本直接读 `process.argv`，用[脚本路径](../../docs/projects/commands.md#已有命令)；`exports.cli` 中直接写 YAML 路径时，组合请求收到的是数组，见 [`$input` 对照表](../../docs/plugins/binding.md#项目入口)。

## 在组合请求中解析参数

如果命令入口是一个已经接收原始参数数组的 YAML 请求，可在请求中调用 [`cli.command`](jr.yaml)，把解析结果交给另一个动作。这里用它实现[声明命令行](README.md)中的 `title` 命令，比较两种入口。

从[完整安装版](../../docs/installation/start.md#运行-jr)的 `readme` 所在目录复制以下内容到新的工作目录：

- [`examples/command-tree/text.mjs`](../../examples/command-tree/text.mjs) 复制为 `text.mjs`。
- 整个 `plugins/cli/` 复制为 `cli/`，保留其中的 `jr.yaml` 和实现文件。

只有单独构建的 `command.mjs` 和随附资源时，改按[独立制品的准备步骤](#从独立制品准备示例)取得这两项。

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

### 把解析结果交给回调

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

- `args` 是读取参数数组的普通槽位，`action` 是[回调参数](../../docs/plugins/binding.md#回调参数)。`{$format: {}}` 只指定目标。
- 解析成功后，`cli.command` 才把 `{text: "Quick start", upper: true}` 交给 `format` 校验和处理。
- `jr title --help` 显示帮助并跳过回调。外层 `output: terminal` 写出结果或诊断并设置退出码。

### 从独立制品准备示例

从制品目录把 `examples/command-tree/text.mjs` 复制到空工作目录，在旁边新建 `cli/` 并放入 `command.mjs`。将下列动作声明保存为 `cli/jr.yaml`：

```yaml
exports:
  actions:
    command:
      module: ./command.mjs
      slots: [/args]
      callbacks:
        /action: {schema: {type: object}}
```

回到[组合请求示例](#在组合请求中解析参数)，从创建 `text.mjs` 同级的 `jr.yaml` 继续。
