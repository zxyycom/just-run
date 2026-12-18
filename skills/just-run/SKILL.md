---
name: just-run
description: 使用 Just Run（jr）查找、接入和调用工具，用 YAML 组合动作、批量执行，或把 JS/TS 函数做成可跨项目复用的插件和 CLI。
---

# 用 JR 调用和编写插件

直接操作用命令，传递结构化结果用 YAML 组合动作。先查已有工具，只为缺的步骤写插件。

用 `global-jr check` 核对 `entry` 和 Node.js 版本。有 `readme` 时从该路径查本版规范和示例。只有 `just-run.min.mjs` 时，用 Node.js 24.18+，将 `JR_INVOKED_AS` 临时设为下文的命令名（`jr` 或 `global-jr`），用 `node <文件绝对路径> …` 代替该命令。缺少入口时请用户提供同版文件。

## 选对项目和入口

`jr` 从当前目录向上查找最近的 `jr.yaml`，找不到项目才使用全局环境。选中项目后，缺少的命令不会再到全局查找。`global-jr` 显式使用全局命令。

| 想做什么 | 怎么调用 |
| --- | --- |
| 查看项目命令 | 用 `jr --help` 看路径。有 `defaultCli` 时用 `jr <子命令>`；否则用 `jr <导出名> …` |
| 查项目公开的命令和动作 | 在项目根运行 `global-jr plugin list --project .`，再用 `global-jr plugin info <名称> --project .` 查输入、示例和返回约束 |
| 确认使用的是哪份工具 | `global-jr project list --project .` 找依赖别名，`global-jr project info <别名> --project .` 看 `source`、`version`、实际目录 `directory` 和入口 `entries`。包另看 `packageVersion`；查全局时去掉 `--project .` |
| 查全局工具 | `global-jr plugin list`，用 `global-jr <命令> …` 调用。全局子命令优先，重名时用 `global-jr project run <依赖别名> <命令> …` |

`--project .` 只查当前目录。在子目录中，把 `.` 换成项目根路径。全局启用的工具要在项目请求中作为动作使用，仍需由该项目声明。

**查不到依赖动作时**：使用方声明了 `exports` 时，`plugin list` 只列公开入口。用 `global-jr project inspect` 查最近清单的 `plugins` 绑定，再按上表找依赖的 `directory`，用 `global-jr plugin info <原动作名> --project <directory>` 查契约。同名命令和动作会返回数组，按 `kind` 区分 `cli` 和 `action`。

在命令树中逐级用 `--help` 查看子命令和参数。看到对象示例时，改用 `--help=cli` 取得该路径的命令行。纯分组只提供文本示例；直接启动的脚本自行解释参数，先查 `plugin info` 的 `help` 和 `example`。

**命令和动作可以来自不同地方**。例如在项目 A 中执行 `global-jr run ../B/count.yaml`，全局提供 `run` 命令，A 提供请求里的动作，B 只提供请求文件。`preview` 也是如此。没有项目时，在请求路径前用 `--config local.yaml` 指定动作绑定，预览和执行用同一配置。

## 缺少依赖时

查询和执行不代为安装。先核对使用方清单和来源，获准写入后再操作。以下命令在使用方根目录执行；省略 `--project .` 会改全局环境。

- 已有声明：`global-jr install --project .` 恢复依赖。仅无目标的 `install` 可加 `--frozen-lockfile`，要求相应锁已匹配，不改锁，但仍可下载和写入模块。工作区指向具体成员，共享锁和存储可能受影响。
- 受信源码或插件包：`global-jr add ../tool --project .` 跟随目录，或用 `global-jr add ../tool.tgz --project .` 接入包。子目录用 `./tool`，裸名可能访问包源。Node 依赖管理需 pnpm 11.9.0，压缩包还需系统 tar。目录引用不会恢复作者依赖。
- JR 发行版：`global-jr use ./feed/jr.yaml --project .` 启用。不要把 `install <目标>` 一律当作预取：JR 发行目标只下载，但已绑定的 `package` 别名可能换版。来源冲突时停止核对。

接入后复查目录和命令帮助。只在明确需要短命令时，对全局工具用 `global-jr link <命令名>`，用 `unlink` 撤销。`inPath` 只反映进程继承的 PATH；持久设置用 `global-jr setup` 预览，修改须另行授权，生效后在新终端验证实际命令。

## 调用已有动作

按动作声明的输入格式传值。预览会加载模块，只对受信项目或配置操作。核对动作和输入后，再按授权执行同一请求。下面的 `trim` 和 `count` 均由下一节的示例插件提供。

- **字符串**：`global-jr preview trim " JR "` → `global-jr run trim " JR "`。这里写动作名，不加 `$`；第二个参数按原文传入。
- **结构化输入**：把下面的请求保存为 `count.yaml`，依次用 `global-jr preview count.yaml`、`global-jr run count.yaml`。

```yaml
run:
  $count: {text: "Just Run"}
```

`run` 下写一个 `$动作名: 输入`。输入是一个 JSON 值。`count` 返回数字 `8`，`run` 输出 `[{"id":"default","result":8}]`。

**直接读数据文件**：在下节示例的副本中，给 `exports.cli` 增加 `measure <path>: {call: $count, input: file}`。用 `jr measure title.json` 或 `jr measure -`（标准输入），内容只写 `{"text":"Just Run"}`，结果为 `8`。这种命令读取 YAML/JSON 值，不加 `run` 外层；声明了槽位或回调时，输入还能选择调用目标，只读受信数据。`global-jr run count title.json` 则传入字面字符串 `title.json`。

**跨项目复用**：如果相邻的 `tools/` 项目已公开 `count`，在使用方的 `jr.yaml` 引入它。只需调用时写 `plugins` 即可；想提供自己的命令，再写 `exports.cli`：

```yaml
plugins:
  tools: ../tools/jr.yaml
exports:
  cli:
    size <text>: $tools.count
```

在使用方目录执行 `jr size "Just Run"` 得到 `8`。请求 `run: {$tools.count: {text: "Just Run"}}` 直接调用同一动作，取 `result` 即可。

已安装的直接依赖可把路径换成 `{package: 包名}`，调用方式不变。提供方指定 `defaultAction: count` 后才可把 `$tools.count` 简写为 `$tools`。要改名挂载整棵公开命令树，在 `commands` 下写 `新名称: tools#cli/原命令名`。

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
- 清单可整值引用项目内数据，如 `version: ./package.json#/version`、`schema: $/defs/request`。Schema 内部的 `$ref` 属于 JSON Schema。用 `global-jr project inspect` 查展开值，不在请求中跨文件取值。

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

普通值在预览时就按输入 Schema 检查。嵌套表达式先查目标和输入，取用时再检查实际结果；未取用时不求键、不调用。

## 让调用方选择实现

用 `callbacks` 让调用方选择动作，等运行时再传实参。例如 `route` 整理文本后交给调用方选定的发送动作。在 `tools/text.mjs` 里追加：

```js
export const a = text => "a:" + text;
export const b = text => "b:" + text;
export const route = ({text, via}, ctx) => ctx.call(via, trim(text));
```

在 `exports.actions` 下追加：

```yaml
a: ./text.mjs#a
b: ./text.mjs#b
route:
  module: ./text.mjs#route
  callbacks:
    /via: {schema: {type: string}, resultSchema: {type: string}}
```

在 `tools/` 预览并运行 `run: {$route: {text: " JR ", via: {$a: {}}}}`，`result` 应为 `a:JR`。只把 `$a` 换成 `$b`，结果变为 `b:JR`。预览检查回调绑定和空对象占位，`{}` 不是实参。执行 `ctx.call` 时，实参和返回值都要满足双方契约。

## 交付给另一个项目

在受信的作者项目根确认 `commands` 是否覆盖默认操作。默认构建需 Bun：

- 需要继续挂载：用 `global-jr pack ../tool.tgz`（另需 pnpm 11.9.0、tar 和含包名、精确版本的 `package.json`）。在独立使用方用 `add` 接入，在没有作者源码的环境复查帮助、调用结果和资源。
- 只要独立命令：用 `global-jr build` 构建显式声明的 `exports`。mini 的 `input: file` 不能直接指向带槽位或回调的动作；改用单个 `run` 的固定 YAML 组合，预先绑定目标，用 `{$input: {}}` 取数据。把 `.mjs` 和所需资源一起复制到空目录，断网用 Node 试跑。
- 要用 JR 发行源选版：在清单声明 `name`、精确 `version` 和 `description`，构建后用 `global-jr publish` 生成本地发行清单。交付的是可执行入口和公开动作，不能再挂载命令树。

交接给其他助手时，用 `global-jr skill` 取出本版完整 Skill。单文件也内嵌了原文。
