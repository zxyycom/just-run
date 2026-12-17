# 把已有 CLI 换成 CLI 插件

要保留现有 Node 命令的参数和输出，在 [`exports.cli`](../../docs/projects.md#已有命令) 写脚本路径。希望把参数解析、帮助和输出交给插件时，把业务函数导出，再把命令入口换成 YAML。下面的例子让 `jr greet Ada --times 2` 和 `$greet` 共用一个普通函数。

## 用本地源码试跑

按[源码入口](../../docs/development.md#从本仓运行)准备 `jr`。假设自己的工具目录与 `just-run/` 相邻。以下三个文件均放在自己的工具目录。已有业务模块时，只需调整清单中的路径、函数名和参数映射。

`messages.mjs` 负责生成文本：

```js
export function greet({who, count, loud}) {
  return (who + (loud ? "!" : ".") + "\n").repeat(count);
}
```

`jr.yaml` 引入[插件项目](jr.yaml)，分别公开命令和动作：

```yaml
name: greeter
version: 1.0.0
description: 问候
plugins:
  cli: ../just-run/plugins/cli/jr.yaml
exports:
  actions:
    greet: ./messages.mjs#greet
  cli:
    greet: {module: ./command.yaml, output: terminal}
```

`command.yaml` 将 `--times` 映射到函数的 `count`，把原始参数交给插件：

```yaml
run:
  $cli.command:
    name: greet
    args: {$input: {}}
    positional: [who]
    options:
      times: {type: integer, field: count, default: 1, description: 重复次数}
      loud: {type: boolean, description: 使用感叹号}
    action: {$greet: {}}
```

在工具目录运行 `jr greet --help` 查看帮助；`jr greet Ada --times 2 --loud` 输出两行 `Ada!`。要让其他动作使用结果，在[请求](../../docs/request-syntax.md)里直接写 `run: {$greet: {who: Ada, count: 2, loud: true}}`。命令行的默认值只对命令生效。

## 参数与返回值

以下字段由 [`command` 插件](command.ts)解释。命令行参数按 Node 的长选项解析，支持 `--` 终止选项。示例中 `cli` 是依赖别名。

| 字段 | 用途 |
| --- | --- |
| `name`、`description` | 命令名和可选说明，用于生成 `-h`、`--help` |
| `args` | 字符串数组，YAML 命令用 `{$input: {}}` 取得 |
| `positional` | 按顺序列出必填位置参数名，默认空数组 |
| `options` | 以长选项名为键。每项声明 `type: string`、`integer` 或 `boolean`，可以指定 `field`、同类型 `default` 和 `description` |
| `exclusive` | 一组互斥的选项名，按用户实际输入检查。默认值不参与互斥判定 |
| `action` | 用 `{$动作名: {}}` 指定目标。插件用解析后的对象调用该函数 |
| `output` | 默认原样写字符串，其他值按 JSON 输出一行。`json` 总是输出 JSON；`terminal` 使用函数自己返回的完整终端结果 |

帮助和默认成功输出的退出码为 0，命令行参数错误为 2，业务函数抛错为 1。

两处 `output: terminal` 分别控制一次传递：

- **`jr.yaml` 的 `exports.cli`**：让 `jr` 按[终端结果约定](../../docs/projects.md#yaml-命令的终端输出)处理插件返回的对象。问候示例只需要这一处。
- **`command.yaml` 的 `$cli.command`**：业务函数已经返回 `{stdout, stderr, exitCode}` 时再加这一处，插件直接转交它，保留自定义退出码。

## 保留已有工具的输出

以下是适配片段，假设业务模块 `messages.mjs` 已经有 `read` 和 `probe` 两个普通函数，分别返回 `{text, diagnostics}` 和统计数组。保留它们的直接导出，另将 `dispatch: ./messages.mjs#dispatch` 声明在 `plugins` 下，供命令选择函数。将上例的 `command.yaml` 换成：

```yaml
run:
  $cli.command:
    name: peek
    args: {$input: {}}
    positional: [file]
    options:
      links: {type: integer, field: depth}
      budget: {type: string}
      probe: {type: integer}
      show-root-links: {type: boolean, field: showRootLinks}
    exclusive: [links, budget, probe]
    action: {$dispatch: {}}
    output: terminal
```

把 `exports.cli` 中的命令名换成 `peek`，保留 `module` 和 `output`。在业务模块中补上分流函数，按工具需要检查参数范围。这个例子假设两个函数都是同步的：

```js
export function dispatch({probe: limit, ...query}) {
  if (limit < 0 || query.depth < 0) {
    return {stdout: "", stderr: "深度须为非负整数\n", exitCode: 2};
  }
  if (limit !== undefined) {
    const rows = probe({...query, depth: limit});
    return {stdout: JSON.stringify(rows) + "\n", stderr: "", exitCode: 0};
  }
  const {text, diagnostics} = read(query);
  return {stdout: text, stderr: diagnostics, exitCode: 0};
}
```

`jr peek A.md --probe 0` 走探测分支；同时给出 `--budget lines=20` 时，插件会在调用函数前报告互斥错误。保留原命令期间，用相同样本对照两路输出和退出码。

## 独立构建与安装

以问候命令为例，在工具目录运行 `jr build`（需要 Bun），单独复制 `dist/greet.mjs` 即可用 `node greet.mjs Ada` 运行。要在本机其他目录使用，运行 [`jr install .`](../../docs/installation.md#从作者目录安装)。若已在本地源发布 `cli`，可以把依赖改为 `cli: {project: cli, source: local}`，先执行 `jr install` 固定插件版本，再构建。
