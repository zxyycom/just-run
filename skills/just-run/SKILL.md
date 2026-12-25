---
name: just-run
description: 用 Just Run（jr）查找、预览和调用插件，写 YAML 批次，组合动作、函数或输出 JSON 的程序，交付插件。也用于 JS/TS 嵌入、共享实例与数据、选择本地或托管执行、按原号查单、协调额度、管理本机服务和订阅事件。
---

# 用 JR 调用和编写插件

一次操作优先用命令，组合结果用动作。只为缺的可复用步骤写插件。**有提交号先[查原单](#按原号查结果)，不要再次提交。**

| 任务 | 从这里开始 |
| --- | --- |
| 找到工具并执行 | [确认入口](#选对项目和入口) → [预览并调用](#调用已有动作) |
| 补一项能力 | [写函数](#写一个临时插件)或[接入已有程序](#接入已有程序) → [跨项目复用](#跨项目复用)与[交付](#缺少依赖或需要交付时) |
| 复用流程 | 只改数据用[批量请求](#复用输入和批量调用)，按需取值用[槽位](#把动作组合起来)，运行时才有实参用[回调](#让调用方选择实现) |
| 嵌入应用或限制并发 | [从程序调用](#从程序调用) · [协调资源](#协调资源) |
| 关窗后继续执行 | [选择执行和返回方式](#选择执行和返回方式) · [同批前置关系](#同批前置关系) |
| 管理服务或定期巡检 | [管理实例与额度](#管理实例与额度) · [接入项目与订阅事件](#接入项目与订阅事件) |

## 选对项目和入口

`global-jr check` 返回 `readme` 时，从其所在目录查随版文件。只有 `just-run.min.mjs` 时，用 Node.js 24.18+ 在新 PowerShell 会话选择入口：

```powershell
$jrEntry = (Resolve-Path ./just-run.min.mjs).Path
$env:JR_INVOKED_AS = 'global-jr'
node $jrEntry check
```

用 `node $jrEntry …` 代替 `global-jr …`。代替 `jr …` 时先设 `$env:JR_INVOKED_AS = 'jr'`，用后切回 `'global-jr'`。单文件内含本 Skill；示例目录和客户端另取同版完整发行版。

- `jr` 选向上最近的 `jr.yaml`。有 `defaultCli` 用 `jr <子命令>`，否则用 `jr <导出名> …`。逐级看 `--help`，用 `--help=cli` 取命令行示例。只有找不到项目才用全局环境。
- `global-jr --help` 查管理命令，`global-jr plugin list` 查全局工具。要在项目中调用其动作，仍需在使用方声明依赖。拼版、音视频取证、绘图、明选或盲选先查项目别名，再看随版 `plugins/README.md` 的可选项目。

### 查动作和命令来源

在项目根用 `global-jr plugin list --project .` 查公开入口，子目录中把 `.` 换成项目根。查询只读声明，示例不代表执行授权。

- **动作**：`global-jr plugin info count --kind action --project .`。核对 `schema`、`resultSchema`、`slots`、`callbacks` 和副作用；`examples` 每项是一份输入。
- **命令**：`global-jr plugin info notes --path "title format" --project .` 按挂载名查，路径省略根名。对照 `location.entry`、`invocation`、`declaration` 和 `examples` 看入口、用法、原声明和参数。
- **未导出的依赖动作**：`global-jr project list --project .` 找直接依赖，`global-jr project info lib --project .` 查来源。用 `global-jr plugin info route --alias lib --kind action --project .` 查契约，请求写 `$lib.route`，嵌套动作也按使用方绑定改名。
- **独立文件**：`global-jr plugin info notes --artifact "./out/notes.mjs" --path "title format"` 用原导出名。按 `resourceRoot` 找 `resources`，直接用 Node 启动时按 `location.invokedAs` 设 `JR_INVOKED_AS`。缺描述时查受信命令的 `--help`；重新挂载前另核对命令树是否可组合。

## 调用已有动作

`run` 和 `preview` 从工作目录查动作。在 A 用 `global-jr run ../B/count.yaml` 调 A 的动作，用 `global-jr run --project ../B ../B/count.yaml` 调 B 的。以下选项互斥，放在文件名或动作名前：

- `--project 目录` 只看指定目录；`--global` 选 `JR_HOME/jr.yaml`。
- `--config local.yaml` 直接绑定模块，不用项目部署、`--version` 或 `--submit`。

预览也加载模块，只用受信项目或配置。核对 `action`、`input`、授权和[执行位置](#选择执行和返回方式)，再按原目录、配置和选版运行。以下用 `tools/`，从零试跑先[创建插件](#写一个临时插件)。

- **字符串**：`global-jr preview trim " JR "` → `global-jr run trim " JR "`，结果 `"JR"`。快捷调用的动作名不加 `$`。
- **对象**：下例存为 `count.yaml`。`global-jr preview count.yaml` → `global-jr run count.yaml`，得到 `[{"id":"default","result":8}]`。`run` 下只写一个 `$动作名: JSON值`。

```yaml
run: {$count: {text: "Just Run"}}
```

## 写一个临时插件

在空目录 `tools/` 创建两个文件。`text.mjs` 导出的函数接收一个输入，返回 JSON 值，也可用 `async`：

```js
export function trim(text) {
  return text.trim();
}

export function count({ text, clean = false }) {
  return (clean ? trim(text) : text).length;
}
```

本例在 `jr.yaml` 中公开 `count` 和 `trim` 两个动作，并给 `count` 配一条命令。若调用方只要计数，`trim` 留作内部函数即可；只需动作时可省略 `cli`：

```yaml
exports:
  actions:
    trim: ./text.mjs#trim
    count: ./text.mjs#count
  cli:
    size <text> [--clean]: $count
```

`#count` 选具名导出，默认导出只写路径。`jr size --help` 显示必填 `<text>` 和开关 `[--clean]`。`jr size " JR " --clean` 传入 `{text: " JR ", clean: true}`，应得到 `2`。再试[动作调用](#调用已有动作)。

### 读取文件或管道

命令收到的是路径或字符 `-`。要读取小型受信 JSON，在 `exports.cli` 加 `measure <path>: ./text.mjs#measure`，在 `text.mjs` 增加：

```js
import { createReadStream } from "node:fs";
import { resolve } from "node:path";
import { json } from "node:stream/consumers";

export async function measure({ path }, { cli }) {
  const stream = path === "-" ? cli.stdin() : createReadStream(resolve(cli.cwd, path));
  return count(await json(stream));
}
```

把 `{"text":"Just Run"}` 存为 `title.json`，运行 `jr measure title.json`，或将同一内容通过管道传给 `jr measure -`，都输出 `8`。这里 `cli.cwd` 是调用目录，`cli.stdin()` 只能取一次。相比之下，`global-jr run -` 读 JR 请求，`global-jr run trim -` 传字符串 `-`。

## 复用输入和批量调用

在 `tools/` 分别保存、预览和运行下面两个请求，按 `id` 取 `result`。先后顺序用[托管前置关系](#同批前置关系)。

`variants` 逐项覆盖对象输入，模板本身不执行。`raw` 得到 `4`，`cleaned` 得到 `2`：

```yaml
run: {$count: {text: " JR "}}
variants:
  raw: {}
  cleaned: {clean: true}
```

`tasks` 代替顶层 `run` 和 `variants`，每项用唯一 `id`，默认独立执行，不传递前项结果。`title` 得到 `"JR"`，`length` 得到 `2`：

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

- 请求的 `$ref` 只取当前文档数据。`$merge` 接收非空数组，按顺序递归合并普通对象，数组和标量由后值替换。两者各自独占一个对象。
- 清单的声明位置能用 `$/defs/base`，请求中它是原文，要写 `{$ref: '#/defs/base'}`。清单还可整值引用 `version: ./package.json#/version`、`schema: $/defs/request`。Schema 内的 `$ref` 属于 JSON Schema。用 `global-jr project inspect` 查展开值。

## 把动作组合起来

固定去空白用 `--clean`。要在不同项目选择预处理动作，用 `slots` 标明哪里可按需取值，其他字段中的对象仍是数据。将 `tools/jr.yaml` 的 `exports.actions` 改为：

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

运行请求 `run: {$count: {text: {$trim: " JR "}}}`，应得到 `2`。`ctx.get` 接受直接值，或按需取只读动作的结果。封装成 YAML 动作时，在槽位中用 `{$input: {}}` 取调用方输入。

普通值预览时按输入 Schema 检查。嵌套表达式先查目标和输入，取用时再查实际结果；未取用时不求键、不调用。

## 让调用方选择实现

`route` 整理文本后才有发送实参，用 `callbacks` 让调用方选择发送动作。在 `tools/text.mjs` 追加：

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

核对回调契约后，在 `tools/` 预览并运行 `run: {$route: {text: " JR ", via: {$a: {}}}}`，应得到 `a:JR`。只换成 `$b` 再试，得到 `b:JR`。预览检查绑定和 `{}` 占位，`ctx.call` 才传实参，实参和返回值都须满足双方契约。

## 跨项目复用

在 `tools/` 旁另建使用方目录，写入 `jr.yaml`。只调用动作时保留 `plugins` 即可；要给人提供命令，再加 `exports.cli`：

```yaml
plugins:
  tools: ../tools/jr.yaml
exports:
  cli:
    size <text>: $tools.count
```

在使用方用 `jr size "Just Run"` 或 `run: {$tools.count: {text: "Just Run"}}` 都得到 `8`。已安装的直接依赖可将路径换成 `{package: 包名}`。仅当提供方声明 `defaultAction: count`，才能把 `$tools.count` 简写为 `$tools`。

## 接入已有程序

只接入能输出 JSON 的程序。仅供人读的输出先找机器格式或适配动作。例如 PATH 中有 `ffprobe` 时，在另一个空目录的 `jr.yaml` 写：

```yaml
plugins:
  probe: {native: ffprobe, args: [-v, error, -show_streams, -of, json]}
```

请求 `run: {$probe: [clip.mp4]}` 把文件名追加到固定参数后，标准输出解析为 JSON。只传受信参数，文件路径按调用目录解释。

`native` 仅限本地；托管或打包用 JS/TS 适配，并核对程序来源和路径。组合示例见随版 `examples/README.md` 的「用已有程序检查视频尺寸」。

音频、视频、图像和绘图插件默认逐次启动 Python。同一 Node 应用反复串行调用时，可按 `docs/plugins/native-processes.md` 用源码绑定进程，用后释放。复用进程不缓存结果，失联先核对产物，不自动重放。

## 缺少依赖或需要交付时

先核对来源和写入授权。在使用方根目录执行下列接入命令，省略 `--project .` 会改全局环境。使用 Node 包时准备 pnpm 11.9.0，压缩包另需系统 tar。

| 目标 | 命令 |
| --- | --- |
| 恢复已有声明 | `global-jr install --project .`。锁必须一致时加 `--frozen-lockfile`，仍可能下载依赖和写入模块。 |
| 联调源码、安装插件包 | `global-jr add ../tool --project .` 或 `global-jr add ../tool.tgz --project .`。本地路径写明 `./` 或 `../`，裸名可能访问包源。作者依赖在作者目录恢复。 |
| 启用 JR 发行版 | `global-jr use ./feed/jr.yaml --project .`。只有 JR 发行目标的 `install <目标>` 表示只下载，包别名可能换版。 |

在受信作者项目先查 `jr.yaml` 的 `commands`，同名作者请求优先。默认用 `global-jr pack` 交付可组合的命令树和动作，用 `global-jr build` 构建独立命令。要写本地发行源，在构建后执行 `global-jr publish`；离线安装包用 `global-jr bundle`。

在请求中组合交付步骤时，按随版 `plugins/README.md` 绑定构建插件。用 `builder.version` 只读核对；写回源码须先取得授权，再指定目标版本和 `write: true`。用 `builder.build` 生成制品，`builder.publish` 写本地发行源。`builder.checksums` 默认新建摘要清单，只复核时传 `verify: true`。参数见 `docs/distribution/build.md`。

交付前在独立使用方仅凭公开入口核对结果或回执。承诺可替换的步骤，只换实现再试一次。交接用 `global-jr skill` 获取同版原文。

## 从程序调用

JS/TS 在 Node.js 24.18+ ESM 项目安装同版 `@just-run/runtime` 压缩包（单独交付）。下例存为 `count.mjs`，`node count.mjs` 应输出 `5`：

```js
import { createRuntime } from "@just-run/runtime";
const jr = createRuntime({ plugins: { count: text => text.length } });
try { console.log(await jr.call("count", "hello")); }
finally { await jr.close(); }
```

- **受信清单**：从 `@just-run/runtime/project` 导入 `openProject`，用 `await openProject("./jr.yaml")` 或 `await openProject({ project: "./tools" })`。切版先试新环境，再关旧环境。
- **应用内共享**：`@just-run/runtime/lifecycle` 管理启停，`@just-run/runtime/data` 按读者绑定操作，固定借用或增量刷新用 `@just-run/runtime/handoff`。按 `packages/runtime/README.md` 把 `packages/runtime/examples/dashboard.mjs` 复制到项目根，`node dashboard.mjs` 应输出 `ok`。
- **托管**：`@just-run/runtime/service` 的 `await connectService({ instance: "default" })` 可能按配置启动服务。先保存 `jr.target`、`jr.instance` 和唯一 `id`。与清单中的已绑定动作一样，用 `jr.call(name, input, {id})` 等结果、`jr.submit(name, input, {id})` 取回执；中断后用服务客户端 `await jr.query(id)` 查原号。
- **Python 和 Rust**：只直连已有的本机回环服务，按 `docs/service/clients.md` 提供地址、核准的进程身份和令牌变量名。

## 协调资源

环境用 `limits` 定义共享池，动作以 `uses` 声明初始占用。请求顶层 `schedule.limits` 限本批，`schedule.resources` 和 `schedule.map` 可增加约束，不能绕过原池。

- **调整占用**：传完整目标，成功后归还省略的池。可换方案用 `ctx.setUsage(target)` 检查 `ok`；`await ctx.wait()` 只通知重试。必须获配用 `await ctx.requestUsage(target, {id, timeoutMs: 30000})`，成功已记账。每次新申请用独立编号，超时只撤销等待。托管接续先保存编号和目标。
- **长期实例**：把同一份 `createResources(limits)` 交给 `createLifecycle` 和 `createRuntime`。实例只计一次长期占用，动作只计增量；释放未确认时保留占用。随版示例见 `packages/runtime/examples/lifecycle.mjs`。
- **外部工作**：插件获配后，在外发前复核所需依赖是否停发。受理不明时按原号核对，不能用并发合并或成功缓存代替持久回执。

## 选择执行和返回方式

- **原命令等结果**：默认在本地执行。若 `jr.yaml` 写了 `deployment: {count: {action: sharedCount}}`，先核对 `default` 实例已授权且开放 `sharedCount`；写了 `instance` 就只用该实例。`preview` 不连服务。`hosted: true` 缺绑定、服务拒绝或失联时停下核对，不在本地重跑。
- **单项先取回执**：仅限已绑定动作的单项 `run`，不带 `schedule`。`global-jr run --submit --id trial count.yaml` 提交，`global-jr batch status --instance default trial` 续查。提交前换成实际实例名和唯一编号并留存。
- **整批托管**：用服务端动作名，跨进程按值交接。组合依赖本地槽位调用时整体部署。提交前保存目标和唯一提交号；停止等待不会取消已接管的工作。
- **先接管、后放行**：请管理员[核对队列能力](#管理实例与额度)，再用 `global-jr batch submit --held` 提交。保存 `id` 和 `submissionId` 供管理员激活。

### 按原号查结果

以下假设服务已运行。新工作才执行第一行；中断后把 `trial` 换成原号，直接查原服务。

| 目的 | 在终端用 `global-jr batch` | 在请求里用客户端动作 |
| --- | --- | --- |
| 提交一次，先取回执 | `submit --config service.yaml --id trial job.yaml`，`job.yaml` 里只写业务请求 | `$svc.request` 传 `config`、`id` 和普通请求对象 `request`，不传文件名 |
| 立即查原号 | `status --config service.yaml trial` | `$svc.query` 只传连接和 `id` |
| 等到不再排队或运行 | `wait --config service.yaml trial` | 在 `request` 或 `query` 动作的输入中加 `wait: true` |

终端的 `--config service.yaml` 可换为 `--instance 配置名` 或 `--connect 地址`。终端省略目标时使用已配置的 `default`；只连现有服务加 `--connect-only`。[客户端动作](#用客户端动作提交和查询)按地址直连，续查时显式指定原服务。

逐项检查 `items`。只有 `done`、`failed`、`cancelled` 已结算，只取 `done` 的 `result`。`paused` 或 `unconfirmed` 也会结束等待，须核对原单。

### 按执行引用控制

要一次控制几项，可以跨提交选择。沿用原服务的连接选项，用 `global-jr service health --connect-only` 确认 `executionControl: 1`；能力不符时停止，拆成多次操作可能只改了一部分。把下面的 `a`、`b` 换成回执里的 `items[].executionId`，每次新控制先保存唯一操作号。

| 目的 | 终端用 `global-jr execution` | 请求里用[客户端动作](#用客户端动作提交和查询) |
| --- | --- | --- |
| 查具体执行 | `query a b` | `$svc.queryExecutions` 传 `executionIds` |
| 一起暂停，再单独恢复 a | `control pause-1 pause a b`，再用 `control resume-1 resume a` | `$svc.controlExecutions` 传 `id`、`op`、`executionIds` |
| 回包丢失，按操作号查当前结果 | `status pause-1` | `$svc.queryControl` 传 `id` |

记录保留期间，原操作号、原动作、原顺序重放只返回当前回执。`stop` 后逐项核对取消结果。获准重跑已结算的项时用 `rerun`，选齐原单中的全部直接和间接前置（含 `observes`）。按输入顺序核对新执行号和不变的 `taskId`。选择条件和清理影响见随版 `docs/hosting/executions.md`。

### 用客户端动作提交和查询

从完整发行版复制 `plugins/just-run/service/`（含 `jr.yaml`、`actions.mjs`）。在 `plugins/` 旁新建 `app/`，在 `app/jr.yaml` 写 `plugins: {svc: ../plugins/just-run/service/jr.yaml}`。

客户端动作只连已有服务，`config` 相对调用目录，与 `connect` 二选一。都省略时直连 `127.0.0.1:7310`，不查默认实例，不取本机管理密钥。受保护服务另用 `tokenEnv` 指定令牌变量名。

若 `app/service.yaml` 指向已启用 `echo` 的受信服务，在 `app/` 把下例存为 `send.yaml`，换成唯一提交号。预览只查外层调用，确认后用 `global-jr run send.yaml` 提交一次：

```yaml
run:
  $svc.request:
    config: ./service.yaml
    id: trial
    wait: true
    request:
      run: {$echo: {text: hello}}
```

回执在外层 `result`。续查用 `run: {$svc.query: {config: ./service.yaml, id: trial}}`，填原号。补传本机文件用 `global-jr batch submit`，核对服务、用途和整批展开后的路径，获准才加 `--inputs`。`$svc.request` 和 Node 包的 `submit` 都不授权读本机文件。

### 同批前置关系

托管请求用 `schedule.relations` 指定启动条件。键是等待方，数组列前置项，双方用同批 `tasks` 的 `id` 或 `variants` 键。关系不传值；要取只读动作结果用[槽位](#把动作组合起来)。

在[临时插件](#写一个临时插件)的 `tools/` 将以下请求保存为 `ordered.yaml`，这里的 `count` 接收对象：

```yaml
run: {$count: {text: " JR "}}
variants:
  raw: {}
  cleaned: {clean: true}
schedule:
  relations:
    cleaned: {dependsOn: [raw]}
```

1. `global-jr preview ordered.yaml` 中 `cleaned` 的 `dependsOn` 应为 `["raw"]`，表示等 `raw` 成功。改成 `observes` 再预览，表示等结束（含失败或确认取消）。
2. 确认服务也提供相同的 `count`，用新号[整批提交](#按原号查结果) `ordered.yaml`，或把请求放进 `$svc.request` 的 `request`。本地 `run` 不能直接执行这份计划。
3. 按原号查 `items`：正常时 `raw` 得到 `4`，`cleaned` 得到 `2`。若 `raw` 失败，原写法下 `cleaned` 不执行，状态 `failed`，`error` 指出 `raw`。

整批 `stop` 会阻止尚未启动的清理项。重跑已结算的工作前先核对授权：整批重跑保留关系，只有无前置的项可单独重跑为不带关系的新批次。

## 管理实例与额度

已有服务先用 `global-jr service health --connect-only` 核对进程 `instance` 和 `admin: true`。只在有授权时管理，默认选 `default`；换实例用 `--instance 配置名`，不填进程身份。

- **首次部署**：确认 `JR_HOME` 已启用全局 JR，选空闲端口，用 `global-jr service configure --listen 127.0.0.1:7310` 建配置。需要共享池时先填 `init.limits`。常驻用 `global-jr service start`；按需在建配置时加 `--auto-start`，用 `global-jr service health` 唤醒。可同时配置 `--idle-timeout-ms 60000`，连续空闲 60 秒退出。重启后核实新进程再查原号。
- **队列和激活**：先核对 `health` 和 `service manage inspect` 的 `queueVersion: 2`。`move` 只改尝试次序。激活时用 `pause` 让旧项等新批全部结算；只等指定执行用 `hold`，另核对 `health` 的 `executionControl: 1`。改序和等待须传本次查队的 `revision`，按随版 `docs/hosting/queue.md` 选择目标并保留原请求。
- **等待额度**：零容量拒绝新增正需求，余量不足才等归还。临时暂停用 `pause-limit`，恢复用 `resume-limit`。用 `global-jr service manage inspect --connect-only` 查 `items[].request.requestId`，以此编号执行 `cancel-usage` 撤销等待，不停止批次。
- **外部进程只借额度**：用 `global-jr service manage lease --file lease.json`，保存实例、`owner`、`id`。`queued` 用 `query` 续查或 `cancel` 撤销，`granted` 才开工，用完才 `release`。参数见随版 `docs/hosting/limits.md`。
- **升级**：按 `docs/hosting/recovery.md` 核对状态版本，停写后成组备份。状态不兼容时须先在原版排空，再为新版准备独立状态目录。

## 接入项目与订阅事件

以下沿用[核对过的实例](#管理实例与额度)。

1. **接入或换版**：在 `target.yaml` 写 `project: /绝对路径/jr.yaml`，可加 `entry` 选 `exports.services`。用 `global-jr service manage preview-attach --file target.yaml` 核对来源、动作、规则和额度。管理员确认后给原输入加 `revision: <preview.revision 的值>`，另存为 `approved.yaml`，用 `global-jr service manage attach --file approved.yaml` 接入。换版重新预览确认。
2. **持久规则**：动作已启用时，管理员用 `global-jr service manage subscribe --file rule.yaml` 注册。服务监测时间和共享余量；外部事件用 `global-jr service manage event --file event.yaml` 传 `source`、`object`、递增的 `sequence`，数值观测改用 `observe` 并加 `value`。用 `global-jr service manage inspect` 按规则和对象查 `lastId`，再查原单。试跑、退订与退出见 `docs/service/attachments.md`。
