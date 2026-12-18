---
name: just-run
description: 用 Just Run（jr）查找和调用工具，把函数或输出 JSON 的程序接入项目，用 YAML 组合动作、批量执行，或编写可跨项目复用的插件和命令。
---

# 用 JR 调用和编写插件

先找已有能力，只为缺的步骤写代码。项目用 `jr.yaml` 声明依赖和公开入口；请求选择本次调用的动作与输入。

| 需求 | 做法 |
| --- | --- |
| 只做一次操作 | 优先用已有命令，逐级看 `--help`。结构化示例可用 `--help=cli` 查看命令行。 |
| 把结果交给下一步 | 查动作的输入、返回值和副作用，直接传结构化数据。 |
| 已有程序能输出 JSON | 本地用 `native` 绑定，传字符串参数数组。只有人读输出时，先找机器输出选项或现成适配动作。 |
| 缺一项可独立复用的能力 | 用函数实现，绑定为动作。内部辅助步骤留在代码里。 |
| 不同项目共用流程 | 数据会变就传参数，按需取值用槽位，运行时才有实参的步骤用回调。 |

## 选对项目和入口

用 `global-jr check` 核对入口。有 `readme` 时，从该路径查本版离线说明。只有 `just-run.min.mjs` 时，用 Node.js 24.18+，为本次调用将 `JR_INVOKED_AS` 设为 `jr` 或 `global-jr`，用 `node <文件绝对路径> …` 代替相应命令。缺少入口时请用户提供同版文件。

- **当前项目**：`jr` 选择向上最近的 `jr.yaml`。有 `defaultCli` 时用 `jr <子命令>`，否则用 `jr <导出名> …`。项目缺命令会报错，找不到项目才使用全局环境。
- **全局工具**：`global-jr --help` 查管理命令，`global-jr plugin list` 查全局依赖的命令。全局启用的工具仍要在使用方声明才能作为项目动作调用。
- **动作来源**：在 A 项目执行 `global-jr run ../B/count.yaml`，全局提供命令，A 提供动作，B 提供请求文件。`preview` 同理。没有项目时，在请求路径前用 `--config local.yaml` 指定绑定。

在项目根用 `global-jr plugin list --project .` 查公开入口，再用 `global-jr plugin info <名称> --project .` 看契约。子目录中把 `.` 换成项目根路径。

同名项看 `kind` 和 `project`。使用方声明了 `exports` 时，只列公开入口。要查依赖，用 `global-jr project inspect` 找别名，再用 `global-jr project info <别名> --project .` 确认来源、版本和 `directory`。在这个目录查提供方的原动作名。

## 写一个临时插件

已有动作时直接看「调用已有动作」。从零试跑时，在空目录 `tools/` 里创建以下两个文件。最简单的动作就是一个函数：接收一个输入，返回 JSON 值，也可以用 `async`。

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

在这个目录用 `jr size --help` 查看签名，运行 `jr size " JR " --clean`，传入的是 `{text: " JR ", clean: true}`，应得到 `2`。

## 调用已有动作

先核对输入约定。预览会加载模块，只对受信项目或配置操作。以下示例使用 `tools/` 中的 `trim` 和 `count`。在该目录试跑：

- **原文字符串**：`global-jr preview trim " JR "`，确认后执行 `global-jr run trim " JR "`。快捷调用写动作名，不加 `$`。
- **结构化输入**：把下面的请求保存为 `count.yaml`，依次用 `global-jr preview count.yaml`、`global-jr run count.yaml`。预览和执行使用同一项目与配置。

```yaml
run: {$count: {text: "Just Run"}}
```

`run` 下写一个 `$动作名: 输入`，输入是一个 JSON 值。命令输出 `[{"id":"default","result":8}]`。

**直接读数据文件**：可在 `exports.cli` 加 `measure <path>: {call: $count, input: file}`，用 `jr measure title.json` 读取 `{"text":"Just Run"}`。文件不带 `run` 外层；槽位可以选择动作，只读受信输入。

**跨项目复用**：另建与 `tools/` 并列的使用方目录，写入以下 `jr.yaml`。只需调用时保留 `plugins` 即可；要给人提供命令，再加 `exports.cli`：

```yaml
plugins:
  tools: ../tools/jr.yaml
exports:
  cli:
    size <text>: $tools.count
```

在使用方运行 `jr size "Just Run"`，或执行请求 `run: {$tools.count: {text: "Just Run"}}`，计数都是 `8`。换成已安装的直接依赖时，将路径换为 `{package: 包名}`。只有提供方指定了 `defaultAction: count`，才可以把 `$tools.count` 简写为 `$tools`。

## 选择执行和返回方式

先看谁提供动作，再看调用方要等到什么时候。动作能返回 Promise，不代表关掉终端后还能继续执行。

- **本地取结果**：用 `global-jr run` 等待当前进程执行完毕，按项读取 `result`。动作来自当前项目或显式配置。
- **交给已有服务**：确认目标服务和绑定，使用受信配置，例如 `global-jr batch submit --config service.yaml --id trial request.yaml`。用本次唯一的提交号替换 `trial`。拿到回执表示服务已接管，客户端可以退出。动作由服务提供，本地预览不能证明远端绑定相同。
- **等待托管结果**：用同一提交号执行 `global-jr batch wait --config service.yaml trial`。逐项检查 `items`，只有 `done` 才读取 `result`。暂停或受理不明时也会返回。若提交中断，用 `global-jr batch status --config service.yaml trial` 先查原单。

## 复用输入和批量调用

回到 `tools/`，分别保存、预览和运行以下两份请求。用 `id` 找到对应的 `result`。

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

用 `callbacks` 让调用方选择动作，等运行时再传实参。例如 `route` 整理文本后交给调用方选定的发送动作。在 `tools/` 的 `text.mjs` 里追加：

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

## 接入已有程序

例如 PATH 中有 `ffprobe` 时，在另一个空目录的 `jr.yaml` 里写：

```yaml
plugins:
  probe: {native: ffprobe, args: [-v, error, -show_streams, -of, json]}
```

请求 `run: {$probe: [clip.mp4]}` 把文件名追加到固定参数后，标准输出解析为 JSON。只传受信参数，文件路径按调用目录解释。

要把结果交给判断函数，见本版 README 的「用已有程序检查视频尺寸」。随版示例在 `examples/video-size/`。默认打包需要模块或 YAML 入口，交付前另查程序由谁提供、如何定位。

## 缺少依赖或需要交付时

先核对来源和写入授权。在使用方根目录执行下列接入命令，省略 `--project .` 会改全局环境。使用 Node 包时准备 pnpm 11.9.0，压缩包另需系统 tar。

| 目标 | 命令 |
| --- | --- |
| 恢复已有声明 | `global-jr install --project .`。锁必须一致时加 `--frozen-lockfile`，仍可能下载依赖和写入模块。 |
| 联调源码、安装插件包 | `global-jr add ../tool --project .` 或 `global-jr add ../tool.tgz --project .`。本地路径写明 `./` 或 `../`，裸名可能访问包源。作者依赖在作者目录恢复。 |
| 启用 JR 发行版 | `global-jr use ./feed/jr.yaml --project .`。只有 JR 发行目标的 `install <目标>` 表示只下载，包别名可能换版。 |

制作交付物时，先在作者项目查 `commands`。要保留命令树和动作供别人组合，选 `global-jr pack`；只交付独立命令，选 `global-jr build`；要用 JR 发行源选版，再用 `global-jr publish`。依赖版本、资源和构建限制见本版 README 的安装与交付说明。

交付前在独立使用方仅凭公开入口试跑，核对结果或回执。若承诺能替换某一步，只换实现再试一次。交接给其他助手用 `global-jr skill` 获取同版原文。
