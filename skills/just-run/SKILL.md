---
name: just-run
description: 使用 Just Run（jr）查找和调用工具，用 YAML 组合已有动作、批量执行，或把 JS/TS 函数做成可跨项目复用的插件和 CLI。
---

# 用 JR 调用和编写插件

先查已有命令和动作。直接操作用命令，要传递结构化结果就用 YAML 组合动作。缺少实现时，只为缺的那一步写临时插件。

## 选对项目和入口

`jr` 从当前目录向上查找最近的 `jr.yaml`，找不到项目才使用全局环境。选中项目后，缺少的命令不会再到全局查找。`global-jr` 显式使用全局命令。

| 想做什么 | 怎么调用 |
| --- | --- |
| 查看项目命令 | 用 `jr --help` 看路径。有 `defaultCli` 时用 `jr <子命令>`；否则用 `jr <导出名> …` |
| 查项目公开的命令和动作 | 在项目根运行 `global-jr plugin list --project .`，再用 `global-jr plugin info <名称> --project .` 查输入、示例和返回约束 |
| 查全局工具 | `global-jr plugin list`，用 `global-jr <命令> …` 调用。全局子命令优先，重名时用 `global-jr project run <依赖别名> <命令> …` |

`--project .` 只查当前目录。在子目录中，把 `.` 换成项目根路径。全局启用的工具要在项目请求中作为动作使用，仍需由该项目声明。

在命令树中逐级用 `--help` 查看子命令和参数。看到对象示例时，改用 `--help=cli` 取得该路径的命令行。纯分组只提供文本示例；直接启动的脚本自行解释参数，先查 `plugin info` 的 `help` 和 `example`。

**命令和动作可以来自不同地方**。例如在项目 A 中执行 `global-jr run ../B/count.yaml`，全局提供 `run` 命令，A 提供请求里的动作，B 只提供请求文件。`preview` 也是如此。没有项目时，在请求路径前用 `--config local.yaml` 指定动作绑定，预览和执行用同一配置。

## 调用已有动作

根据 `plugin info` 的 `kind` 区分命令（`cli`）和动作（`action`）。按声明的输入格式传值。预览会加载模块，只对受信项目或配置操作。核对动作和输入后，再按授权执行同一请求。下面的 `trim` 和 `count` 均由下一节的示例插件提供。

- **字符串**：`global-jr preview trim " JR "` → `global-jr run trim " JR "`。这里写动作名，不加 `$`；第二个参数按原文传入。
- **结构化输入**：把下面的请求保存为 `count.yaml`，依次用 `global-jr preview count.yaml`、`global-jr run count.yaml`。

```yaml
run:
  $count: {text: "Just Run"}
```

`run` 下写一个 `$动作名: 输入`。输入是一个 JSON 值。`count` 返回数字 `8`，`run` 输出 `[{"id":"default","result":8}]`。

**跨项目复用**：如果相邻的 `tools/` 项目已公开 `count`，在使用方的 `jr.yaml` 引入它。只需调用时写 `plugins` 即可；想提供自己的命令，再写 `exports.cli`：

```yaml
plugins:
  tools: ../tools/jr.yaml
exports:
  cli:
    size <text>: $tools.count
```

在使用方目录执行 `jr size "Just Run"` 得到 `8`。请求 `run: {$tools.count: {text: "Just Run"}}` 直接调用同一动作，取 `result` 即可。

## 写一个临时插件

把另一个项目也能单独使用的逻辑写成动作。调用方提供具体数据，命令负责把参数交给动作。

在新建的空目录 `tools/` 里创建以下两个文件。最简单的动作就是一个函数：接收一个输入，返回 JSON 值，也可以用 `async`。

**实现函数**，保存为 `text.mjs`：

```js
export function trim(text) {
  return text.trim();
}

export function count({ text, clean = false }) {
  return (clean ? trim(text) : text).length;
}
```

**绑定入口**，保存为 `jr.yaml`：

```yaml
exports:
  actions:
    trim: ./text.mjs#trim
    count: ./text.mjs#count
  cli:
    size <text> [--clean]: $count
```

`#count` 选模块的具名导出；默认导出只写文件路径。`exports.actions` 公开动作，`exports.cli` 把命令参数组装为对象交给同一动作。`<text>` 必填，`[--clean]` 是可选开关。只需动作时省略 `cli`。

在这个目录用 `jr size --help` 查看签名，运行 `jr size " JR " --clean`，传入的是 `{text: " JR ", clean: true}`，应得到 `2`。再试上面的字符串和请求文件两种调用。

## 复用输入和批量调用

以下两份请求分别保存、预览和运行。用 `id` 找到对应的 `result`。

**同一动作，多组输入**：用 `variants` 给对象输入逐项补字段或改值。模板本身不执行。下例 `raw` 得到 `4`，`cleaned` 得到 `2`。

```yaml
run: {$count: {text: " JR "}}
variants:
  raw: {}
  cleaned: {clean: true}
```

**分别指定动作**：用 `tasks` 代替顶层 `run` 和 `variants`。每项有唯一的 `id`，各项独立执行，前一项的结果不会自动传给下一项。

```yaml
defs:
  base: {text: " JR "}
tasks:
  - id: title
    run: {$trim: {$ref: '#/defs/base/text'}}
  - id: length
    run:
      $count:
        $merge:
          - {$ref: '#/defs/base'}
          - {clean: true}
```

- `defs` 存放当前文件的片段。`$ref` 取数据，`$merge` 接收非空数组，按顺序递归合并普通对象，数组和标量由后值替换。`$ref` 和 `$merge` 各自独占一个对象。上例的 `title` 返回 `"JR"`，`length` 返回 `2`。
- `jr.yaml` 的声明位置可用 `$/defs/base` 简写引用；请求里这个字符串就是原文，要写 `{$ref: '#/defs/base'}`。

## 把动作组合起来

`--clean` 适合固定的去空白操作。如果不同项目要先做不同的文本处理，让调用方传入处理动作，比给 `count` 逐个加开关更合适。

先看接收动作的 `slots`。普通字段中的嵌套对象按数据传入。要让上面的 `count` 接受普通文本或 `trim` 的结果，把 `exports.actions` 下的两行改为：

```yaml
trim: {module: ./text.mjs#trim, readOnly: true}
count: {module: ./text.mjs#count, slots: [/text]}
```

在 `text.mjs` 中保留 `trim`，把 `count` 换成：

```js
export async function count({ text, clean = false }, ctx) {
  const value = await ctx.get(text);
  return (clean ? trim(value) : value).length;
}
```

现在运行请求 `run: {$count: {text: {$trim: " JR "}}}`，应得到 `2`。`ctx.get` 接受直接值，也能按需取只读动作的结果。把请求封装成 YAML 动作时，可在槽位里用 `{$input: {}}` 取调用方传入的值。

## 让调用方选择实现

运行时才知道实参时，用 `callbacks`。例如协议动作负责构造请求，调用方选择发送动作，测试时就能换用离线实现。

1. 在协议动作上声明 `callbacks: {/via: {schema: {type: object}, resultSchema: {type: object}}}`。
2. 在请求里传 `via: {$send: {}}`。`send` 须已绑定且接收、返回对象；`{}` 只占位。
3. 在协议函数里构造好 `request`，再执行 `await ctx.call(input.via, request)`。

## 查本版说明

用 `global-jr check` 自检。若返回 `readme`，打开该路径查本版清单、请求语法和完整示例。单独复制的 `just-run.min.mjs` 内含本 Skill，可在没有项目的目录运行 `node ./just-run.min.mjs skill` 读取。
