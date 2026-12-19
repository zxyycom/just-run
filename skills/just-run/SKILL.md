---
name: just-run
description: 用 Just Run（jr）查询、预览和调用动作，接入函数或输出 JSON 的程序，编写插件和命令，用 YAML 组合与批量执行。也用于在 JS/TS 中嵌入 JR、共享插件实例和数据、从程序调用服务、选择本地或托管执行、申请共享额度、配置按需实例、接入项目、订阅事件和按原号查批次。
---

# 用 JR 调用和编写插件

先找已有能力，只为缺的步骤写代码。项目用 `jr.yaml` 声明依赖和公开入口；请求选择本次调用的动作与输入。

| 需求 | 做法 |
| --- | --- |
| 只做一次操作 | 优先用已有命令，逐级看 `--help`。结构化示例可用 `--help=cli` 查看命令行。 |
| 拼版、音视频取证、绘图、明选或盲选 | 先[查当前项目的入口和别名](#选对项目和入口)。需要另选工具时，查完整发行版 `plugins/README.md` 的「可选项目」。 |
| 把结果交给下一步 | 查动作的输入、返回值和副作用，直接传结构化数据。 |
| 在程序里调用 | [JS/TS 直接传值](#从程序调用)；Python 和 Rust 连接已有服务。 |
| 限制并发、共享额度或退出资源等待 | [协调资源](#协调资源)，先区分容量、余量和暂停。 |
| 已有提交号、关窗后继续执行或定期巡检 | [查原单或提交新工作](#选择执行和返回方式)；需要自动产生新请求时再[接入项目与订阅事件](#接入项目与订阅事件)。 |
| 已有程序能输出 JSON | 本地用 `native` 绑定，传字符串参数数组。只有人读输出时，先找机器输出选项或现成适配动作。 |
| 缺一项可独立复用的能力 | 用函数实现，绑定为动作。内部辅助步骤留在代码里。 |
| 不同项目共用流程 | 数据会变就传参数，按需取值用槽位，运行时才有实参的步骤用回调。 |

## 选对项目和入口

使用终端时先运行 `global-jr check`。返回 `readme` 时，从它所在的目录查下文随版文件。只有 `just-run.min.mjs` 时，用 Node.js 24.18+，为本次调用将 `JR_INVOKED_AS` 设为 `jr` 或 `global-jr`，用 `node <文件绝对路径> …` 代替相应命令。单文件内含本 Skill；需要配套示例或客户端目录时取同版完整发行版。

- **当前项目**：`jr` 选择向上最近的 `jr.yaml`。有 `defaultCli` 时用 `jr <子命令>`，否则用 `jr <导出名> …`。项目缺命令会报错，找不到项目才使用全局环境。
- **全局工具**：`global-jr --help` 查管理命令，`global-jr plugin list` 查全局依赖的命令。全局启用的工具仍要在使用方声明才能作为项目动作调用。
- **动作来源**：在 A 项目执行 `global-jr run ../B/count.yaml`，全局提供命令，A 提供动作，B 提供请求文件。`preview` 同理。要用 B 的动作，在 A 执行 `global-jr run --project ../B ../B/count.yaml`。`--project` 只找指定目录的清单，`--global` 选 `JR_HOME/jr.yaml`，`--config local.yaml` 选本地配置；三者互斥，放在请求路径或动作名前。

在项目根用 `global-jr plugin list --project .` 找公开入口。已知名称时直接查详情，子目录中把 `.` 换成项目根路径：

- `global-jr plugin info <名称> --kind action --project .`：查 `schema`、`resultSchema`、`slots`、`callbacks` 和 `examples`。每个示例是一份输入，不是执行授权。换回调先查目标契约，再用新绑定预览。
- `global-jr plugin info notes --path "title format" --project .`：按实际挂载路径查命令。用 `location.entry` 核实本次命中的文件，用 `invocation` 和 `declaration` 对照调用方式与原声明。
- 只有独立命令时，用 `global-jr plugin info notes --artifact "./out/notes.mjs" --path "title format"`，填原导出名和实际文件，省去 `--project`。`examples` 是参数示例；按 `resourceRoot` 定位 `resources` 列出的随包文件。旧制品缺描述时看受信命令的 `--help`。能查询或执行不代表能重新挂载。
- 使用方未导出依赖动作时，用 `global-jr project list --project .` 找直接依赖别名，`global-jr project info <别名> --project .` 查来源和入口，再用 `global-jr plugin info <原动作名> --alias <别名> --kind action --project .` 查契约。请求写 `$别名.原动作名`，示例里的嵌套动作名也要按使用方绑定调整。

## 写一个临时插件

已有动作时直接看[调用已有动作](#调用已有动作)。从零试跑时，在空目录 `tools/` 里创建以下两个文件。最简单的动作就是一个函数：接收一个输入，返回 JSON 值，也可以用 `async`。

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

查询只读声明。`global-jr preview` 会加载模块并校验已知输入，只对受信项目或配置操作。核对返回数组的 `action` 和 `input`，确认后用相同目录、配置和选版执行。以下在 `tools/` 试跑：

- **原文字符串**：`global-jr preview trim " JR "`，确认后执行 `global-jr run trim " JR "`。快捷调用写动作名，不加 `$`。
- **结构化输入**：把下面的请求保存为 `count.yaml`，依次用 `global-jr preview count.yaml`、`global-jr run count.yaml`。本地选项如 `--config` 放在文件名或动作名前。

```yaml
run: {$count: {text: "Just Run"}}
```

`run` 下写一个 `$动作名: 输入`，输入是一个 JSON 值。命令输出 `[{"id":"default","result":8}]`。

**直接读数据文件**：可在 `exports.cli` 加 `measure <path>: {call: $count, input: file}`，用 `jr measure title.json` 读取 `{"text":"Just Run"}`。文件不带 `run` 外层；槽位可以选择动作，只读受信输入。

**先分清 `-` 的用途**：`global-jr run -` 读请求文档，`jr measure -` 读输入对象，`global-jr run trim -` 传字面量。只有声明的路径字段才按文档目录解析；stdin 文档和命令行选项以调用目录为准，`baseDir` 只覆盖其作用域。一次调用只能读一次 stdin。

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

先看动作环境的 `jr.yaml`，再选返回方式：

- **原命令或请求**：默认在本地执行。项目 `limits` 约束动作的 `uses`。部署方写了 `deployment: {count: {action: sharedCount}}` 时，`count` 改由已授权的 `default` 实例执行 `sharedCount`；指定 `instance` 只连该实例。先核对服务已开放匹配动作。动作声明 `hosted: true` 却无绑定、服务拒绝或失联时，停下核对，不改成本地重跑。
- **先取单项回执**：上述绑定下，`global-jr run --submit --id trial count.yaml` 代替普通 `run`，只接受单项 `run`，不带 `schedule`。事先保存实例和本次唯一编号，续查用 `global-jr batch status --instance default trial`。预览不会确认服务已就绪。
- **整批托管**：用下表的 `batch submit` 或客户端动作，写服务端动作名。本机附件需用 `batch submit --inputs`；先核准目标和槽位中每个 `$file` 的实际路径，包括绝对路径和 `..`。托管调用按值传递，不把本地临时路径或槽位调用当作可持久引用。停止等待不会取消已接管的工作。

下表假设服务已运行。先核对两种入口是否指向同一服务：

- **终端**：`--config service.yaml` 可换为 `--instance 配置名` 或 `--connect 地址`。终端和请求都未指定目标时用已配置的 `default`。只连接、不允许启动时加 `--connect-only`。
- **客户端动作**：用 `config`（相对调用目录）或 `connect`，都省略时直连 `127.0.0.1:7310`。只连接已有服务，不取用本机管理密钥；受保护的服务另需 `tokenEnv` 指定令牌变量名。本地预览只检查外层调用。

| 目的 | 在终端用 `global-jr batch` | 在请求里用客户端动作 |
| --- | --- | --- |
| 提交一次，先取回执 | `submit --config service.yaml --id trial job.yaml`，`job.yaml` 里只写业务请求 | `$svc.request` 传 `config`、`id` 和普通请求对象 `request`，不传文件名 |
| 立即查原号 | `status --config service.yaml trial` | `$svc.query` 只传连接和 `id` |
| 等到不再排队或运行 | `wait --config service.yaml trial` | 在 `request` 或 `query` 动作的输入中加 `wait: true` |

**用动作接入**：从完整发行版复制 `plugins/just-run/service/`（含 `jr.yaml` 和 `actions.mjs`），保留原布局。在 `plugins/` 旁新建 `app/`，在 `app/jr.yaml` 写 `plugins: {svc: ../plugins/just-run/service/jr.yaml}`。若 `app/service.yaml` 指向已启用 `echo` 的受信服务，在 `app/` 将以下请求保存为 `send.yaml`，用 `global-jr run send.yaml` 运行：

```yaml
run:
  $svc.request:
    config: ./service.yaml
    id: trial
    wait: true
    request:
      run: {$echo: {text: hello}}
```

提交前把 `trial` 换成本次唯一的提交号并留存。已有提交号或连接中断，用 `run: {$svc.query: {config: ./service.yaml, id: trial}}` 查原服务，`id` 填原号。回执在外层 `result` 中。逐项查 `items`：只有 `done`、`failed`、`cancelled` 已结算，只取 `done` 的 `result`。`paused` 或 `unconfirmed` 也会结束等待，须核对原单。

本地补传用 `global-jr batch submit`。先按 `docs/hosting.md` 核对目标服务、用途和整批展开后的文件路径，获准后才加 `--inputs`。`$svc.request` 和 Node 包的 `submit` 都不授权读本地文件。

### 从程序调用

JS/TS 用 Node.js 24.18+。按 `packages/runtime/README.md` 在 ESM 项目安装单独交付的 `@just-run/runtime` 同版压缩包。保存下例为 `count.mjs`，用 `node count.mjs` 验证输出 `5`：

```js
import { createRuntime } from "@just-run/runtime";
const jr = createRuntime({ plugins: { count: text => text.length } });
try { console.log(await jr.call("count", "hello")); }
finally { await jr.close(); }
```

- **复用受信清单**：用 `@just-run/runtime/project` 的 `await openProject("./jr.yaml")`。已绑定托管的动作可选 `await jr.call(name, input, {id})` 等结果，或 `await jr.submit(name, input, {id})` 取回执，同一任务只提交一次。切版时新建环境并试调，再关闭旧环境。
- **同一应用共享实例和数据**：用 `@just-run/runtime/lifecycle` 管理启停，`@just-run/runtime/data` 为每个读者单独绑定所需操作。需要固定借用或增量刷新时再用 `@just-run/runtime/handoff`。把 `packages/runtime/examples/dashboard.mjs` 复制到已装包的项目根目录，运行 `node dashboard.mjs` 应输出 `ok`。
- **调用服务**：用 `@just-run/runtime/service` 的 `await connectService({ instance: "default" })` 连接已授权实例，可能按配置启动。先保存 `jr.target`、`jr.instance` 和唯一提交号 `id`。等业务值用 `jr.call(name, input, {id})`，先取回执用 `jr.submit(name, input, {id})`。中断后用 `await jr.query(id)` 查原服务。
- **Python 和 Rust**：只直连已有的本机回环服务，按 `docs/clients.md` 提供地址、核准的进程身份和令牌变量名。

### 协调资源

环境用 `limits` 定义共享池，动作以 `uses` 声明初始占用。请求顶层的 `schedule.limits` 限本批；`schedule.resources` 和 `schedule.map` 可增加约束，不能绕过原池。见 `docs/request-syntax.md`。

- **动作调整**：传完整目标，省略的池在成功时归还。可换方案用 `ctx.setUsage(target)` 立即试，检查 `ok`；`await ctx.wait()` 只通知重试。必须获配用 `await ctx.requestUsage(target, {id, timeoutMs: 30000})`，成功已记账。新申请用独立编号，超时只撤销等待。托管接续先保存编号和目标，见 `docs/plugins.md`。
- **生成任务**：Generate 的必需额度会排队。获配后仍须通过提交前复核；`sending` 或 `unknown` 时按原单核对。并发合并、成功缓存和持久回执分别判断，不能凭相同输入认定是同一单。
- **长期实例**：按 `packages/runtime/examples/lifecycle.mjs` 把同一份 `createResources(limits)` 交给 `createLifecycle` 和 `createRuntime`。实例只计一次长期占用，动作只计增量；释放未确认时保留占用。
- **外部程序自行执行**：仅在有管理权时使用 `global-jr service manage lease`，按 `docs/hosting.md` 的「在外部进程执行，只申请共享额度」保存 `owner` 和 `id`。只在 `granted` 后开工；断线查原号，确认实际释放后才 `release`。这不是批次提交，也不是 Python/Rust 包的动作接口。
- **服务管理**：零容量拒绝新增正需求，余量不足才等归还。临时停发用 `pause-limit`，恢复用 `resume-limit`。经授权连回原服务，用 `global-jr service manage inspect --connect-only` 查 `items[].request.requestId`，`cancel-usage` 用此编号撤销等待，不是停止批次。升级前按 `docs/hosting.md` 的清单停写并成组备份，包括状态主文件和 `<状态文件>.journal/`。

### 接入项目与订阅事件

1. 用 `global-jr service health --connect-only` 核对默认实例。首次部署获授权且 `JR_HOME` 已启用全局 JR 发行版后，选空闲回环端口，用 `global-jr service configure --listen 127.0.0.1:7310` 创建配置，`global-jr service start` 显式启动。核对 `instance` 和 `admin: true`。`--auto-start` 只授权按需启动；另设 `--idle-timeout-ms` 才让按需启动的进程安全闲退。显式启动保持常驻。重启后核实新进程身份再查原号，见 `docs/instances.md`。
2. 在 `target.yaml` 写 `project: /绝对路径/jr.yaml`，可加 `entry` 选 `exports.services` 中的一项。用 `global-jr service manage preview-attach --file target.yaml` 核对来源、动作、规则和额度。管理员确认后给原输入加 `revision: <preview.revision 的值>`，另存为 `approved.yaml`，用 `global-jr service manage attach --file approved.yaml` 接入。换版重新预览确认。
3. 动作已启用、需要新增持久规则时，由管理员用 `global-jr service manage subscribe --file rule.yaml` 注册。时间和共享余量由服务监测；外部事件用 `global-jr service manage event --file event.yaml` 传 `source`、`object` 和递增的 `sequence`，数值观测改用 `observe` 并加 `value`。用 `global-jr service manage inspect` 按规则名和对象核对 `lastId` 是否更新，再按原号查结果。试跑、取消订阅与退出接入见 `docs/attachments.md`。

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

要把结果交给判断函数，见本版 `examples/README.md` 的「用已有程序检查视频尺寸」。`native` 只用于本地运行；要托管或打包，用 JS/TS 动作适配程序，核对由谁提供、如何定位。

音频、视频、图像和绘图命令默认单次启动 Python。需要在同一 Node 应用中反复串行调用时，可按源码仓库 `docs/native-processes.md` 显式绑定进程，按借用范围释放。进程复用不缓存结果；已发送后失联先核对产物，不自动重放。

## 缺少依赖或需要交付时

先核对来源和写入授权。在使用方根目录执行下列接入命令，省略 `--project .` 会改全局环境。使用 Node 包时准备 pnpm 11.9.0，压缩包另需系统 tar。

| 目标 | 命令 |
| --- | --- |
| 恢复已有声明 | `global-jr install --project .`。锁必须一致时加 `--frozen-lockfile`，仍可能下载依赖和写入模块。 |
| 联调源码、安装插件包 | `global-jr add ../tool --project .` 或 `global-jr add ../tool.tgz --project .`。本地路径写明 `./` 或 `../`，裸名可能访问包源。作者依赖在作者目录恢复。 |
| 启用 JR 发行版 | `global-jr use ./feed/jr.yaml --project .`。只有 JR 发行目标的 `install <目标>` 表示只下载，包别名可能换版。 |

制作交付物时，先在作者项目查 `commands`。要保留命令树和动作供别人组合，选 `global-jr pack`；只交付独立命令，选 `global-jr build`；要用 JR 发行源选版，再用 `global-jr publish`。依赖版本、资源和构建限制见本版 README 的安装与交付说明。

交付前在独立使用方仅凭公开入口试跑，核对结果或回执。若承诺能替换某一步，只换实现再试一次。交接给其他助手用 `global-jr skill` 获取同版原文。
