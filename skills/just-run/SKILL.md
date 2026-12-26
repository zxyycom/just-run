---
name: just-run
description: 用 Just Run（jr）查找和调用命令或动作，预览和组合 YAML 请求，编写、复用与交付插件。也用于在程序中调用 JR、选择本地或托管执行、按原号查单、管理服务与订阅事件。
---

# 用 JR 查找、调用和组合命令与动作

普通函数可以直接使用。要把函数、程序或请求公开给其他调用方，用 `jr.yaml` 声明需要的入口。**命令**面向终端，**动作**接收一个 JSON 值并返回一个结果。同一个函数可以两用。先查已有入口，只为缺的步骤写代码。

- 要完成一次操作，先[查入口](#选对目录和入口)，按命令帮助调用，或[预览动作输入](#调用已有动作)。
- 没有项目或只有单文件，可在空目录[做一个能试跑的小工具](#给函数加入口)，再[批量调用](#复用输入和批量调用)、[组合动作](#把动作组合起来)或[跨项目复用](#跨项目复用)。
- 要交付或嵌入应用，见[交付选择](#缺少依赖或需要交付时)和[程序接口](#从程序调用)。
- 需要托管时先[选执行方式](#选择执行和返回方式)。已有提交号或提交中断，先[查原单](#按原号查结果)，不要另投。

## 选对目录和入口

先确认目录和清单可信。用 `global-jr check` 核对 `ok: true` 和入口路径 `entry`。下文用发行版默认命令，定制过全局环境时先查 `global-jr --help`。

- `jr` 从工作目录向上找最近的 `jr.yaml`。项目有 `defaultCli` 时直接写子命令，否则先写导出的命令名。找不到项目才用全局环境，项目缺命令不回退。
- `global-jr` 选全局命令。**操作目标取决于命令**：`preview` 和 `run` 默认用最近项目的动作；管理依赖时省略 `--in .` 会改全局环境。

`global-jr skill` 输出本版原文。若 `check` 返回 `readme`，下文随版路径从该文件所在目录查。临时命令的完整设置见 `plugins/launcher/README.md`。

### 只有单文件时

准备 Node.js 24.18+，在受信的 `just-run.min.mjs` 所在目录新开临时会话。用绝对路径固定入口，切换项目后仍可调用。Bash：

```bash
jrEntry="$PWD/just-run.min.mjs"
jr() { JR_INVOKED_AS=jr node "$jrEntry" "$@"; }
global-jr() { JR_INVOKED_AS=global-jr node "$jrEntry" "$@"; }
global-jr check
```

PowerShell 在临时会话设 `$jrEntry = (Resolve-Path ./just-run.min.mjs).Path`，以下用 `node $jrEntry` 代替命令名。

先设 `$env:JR_INVOKED_AS = 'global-jr'`，试 `node $jrEntry check`。每次切换入口，把变量改为对应的 `'jr'` 或 `'global-jr'`。

单文件可以[从零试跑](#给函数加入口)。其他命令逐级加 `--help`；示例目录、客户端和部署规范需取同版完整发行版。

### 查动作和命令来源

在使用方根目录操作。在子目录中把 `--in .` 的 `.` 换成使用方根路径，指定目录不会向上查找。

- `global-jr deps --in .` 查直接依赖的别名和版本；`global-jr deps book --in .` 核对 `source`、`directory` 和 `entries`。
- `global-jr show --in .` 只列本层公开的入口。即使返回 `[]`，仍可用 `global-jr show --from book --in .` 查直接依赖的原入口。
- `global-jr inspect [文件]` 看展开后的完整清单，含私有绑定。省略文件时从工作目录向上找最近的 `jr.yaml`；也可改用 `inspect --in .`。

`global-jr deps`、`global-jr show` 和 `global-jr exec` 省略 `--in` 时选择全局环境。查询命令 `deps`、`show` 可用 `--source` 改查发行源，HTTPS 源会联网，先核对授权。

全局管理命令优先。工具与管理命令重名时，先用 `global-jr deps` 核对别名，再用 `global-jr exec --from <依赖别名> -- <命令名> [参数...]`。

以下名称用实际查询结果替换。查询不加载业务模块；示例不代表执行授权。同名时用 `--kind action` 或 `--kind cli` 区分。

| 查什么 | 命令 | 核对什么 |
| --- | --- | --- |
| 动作 | `global-jr show count --kind action --in .` | `schema`、`resultSchema`、`examples`、`slots`、`callbacks`、`readOnly` |
| 子命令 | `global-jr show notes --path "title format" --in .` | 子路径不含根名；查 `location.entry` 和 `invocation` |
| 直接依赖的动作 | `global-jr show count --from book --kind action --in .` | 请求写 `$book.count`，嵌套调用同一依赖也加前缀 |
| 直接依赖的命令 | `global-jr show notes --from book --in . --path count` | 返回 `directory` 时，`invocation` 是提供方目录里的用法 |
| 独立命令树 | `global-jr show notes --artifact ./out/notes.mjs --path "title format"` | 用原名查，按 `resourceRoot` 找资源。Node 启动共享制品时按 `location.invokedAs` 设 `JR_INVOKED_AS` |

确认可信后，给结构化命令加 `--help` 看参数。有示例时，用 `--help=cli` 看可复制的命令。脚本自行处理帮助参数。查询范围和字段见随版 `plugins/just-run/project/docs/query.md`。

只在本项目用笔记工具时，运行 `global-jr exec --in . --from book -- notes count "  Notes  "`。
`--from` 必填，取直接依赖别名。`--` 后写公开的根命令名；后续参数原样转交。指定目标失败时核对目录和别名，不改用同名全局工具。

缺工具时查随版 `plugins/README.md`。用 `global-jr settings list --in .` 查设置标识，按 `plugins/settings/README.md` 核对来源和作用域。

凭据只走获准的设置或环境变量，不写入示例、清单或日志。

## 调用已有动作

下面以去空白的 `trim` 和计数的 `count` 为例。没有这两个动作时，先[创建示例项目](#给函数加入口)。

**预览也加载模块**，只用受信项目和配置。预览核对 `action`、`input` 和 `sources`，检查 `deployment`、写入和外发范围。获准后保持目录、选项和输入不变，把 `preview` 换成 `run`。

- **字符串**：`global-jr preview trim " JR "`，再用 `global-jr run trim " JR "`。两个位置参数是动作名和原样字符串，不加 `$`，也不解析 JSON。
- **JSON 值**：将 `run: {$count: {text: "Just Run"}}` 存为 `count.yaml`，执行 `global-jr preview count.yaml`。
  确认后用 `global-jr run count.yaml`，按返回的 `id` 取 `result`。

**请求文件不决定动作来源**。在 A 中运行 `global-jr run ../B/count.yaml` 用 A 的动作；要用 B 的动作，写 `global-jr run --in ../B ../B/count.yaml`。

请求路径相对工作目录，模块路径相对声明文件。选项放在文件名或动作名前。

- `--in 目录` 只查该目录的 `jr.yaml`，`--global` 查 `JR_HOME/jr.yaml`，`--config local.yaml` 直接绑定模块。三者最多选一项。
- 请求和本项目公开的命令用 `--version 别名@精确版本` 临时切换同源已下载的发行依赖。选版不改锁，也不传给子项目。直接配置不用项目部署、`--version` 或 `--submit`。
- `show --from` 和 `exec` 已点名直接依赖，临时选版用 `--in . --version 2.0.0`，不加别名前缀。`exec` 的选项都放在根命令名前。

## 给函数加入口

从零试跑时，在获准的工作区新建并进入空目录 `tools/`，将下面两个文件放进去。除非另有说明，后续命令都在这个目录执行。

`text.mjs` 里写两个函数，分别接收字符串和对象。动作可以返回 JSON 值或解析为该值的 Promise：

```js
export const trim = text => text.trim();
export const count = ({ text, clean = false }) => (clean ? trim(text) : text).length;
```

`jr.yaml` 用 `#` 选择具名导出，默认导出只写模块路径。下面给计数动作配一条命令；只需动作可省略 `cli` 并跳过命令示例。

```yaml
exports:
  actions:
    trim: ./text.mjs#trim
    count: ./text.mjs#count
  cli:
    size <text> [--clean]: $count
```

1. `global-jr show --in .` 应列出动作 `trim`、`count` 和命令 `size`。
2. `global-jr show size --in .` 的 `binding.action` 应为 `count`。
3. `jr size --help` 显示必填文本和开关。`jr size " JR " --clean` 把 `{text: " JR ", clean: true}` 交给 `count`，直接输出 `2`。
4. 按[动作调用](#调用已有动作)保存并试跑 `count.yaml`，应得到 `[{"id":"default","result":8}]`。字符串调用 `trim` 的首项 `result` 应为 `"JR"`。

### 读取文件或管道

- 普通命令把 `-` 当作字符串，由命令函数决定是否读文件或管道。`ctx.cli.cwd` 是调用目录，`ctx.cli.stdin()` 只能取一次。普通动作没有 `ctx.cli`。
- `global-jr run -` 从标准输入读取请求文档。文件和管道示例见随版 `plugins/cli/docs/inputs.md`。

## 复用输入和批量调用

**只换参数**：将下例存为 `many.yaml`。`variants` 每项覆盖对象模板，模板本身不执行。

用 `global-jr preview many.yaml` 查两组输入。`global-jr run many.yaml` 应返回 `raw: 4` 和 `cleaned: 2`。

```yaml
run: {$count: {text: " JR "}}
variants:
  raw: {}
  cleaned: {clean: true}
```

**逐项选动作**，用 `tasks` 代替顶层 `run` 和 `variants`。另存为 `tasks.yaml`，同样预览、运行。`title` 返回 `"JR"`，`length` 返回 `2`。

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

- `$ref` 在执行前按当前请求内的路径取数据。`$merge` 从左到右递归合并普通对象，数组和标量整体替换。两者各自独占一个对象。清单中复用声明的 `$/defs/…` 在请求里只是字符串。
- 项名在批内唯一。书写顺序不保证执行顺序；要等另一项成功见[同批前置关系](#同批前置关系)。要把一个动作的结果传给另一个，用下面的嵌套调用。

## 把动作组合起来

固定处理可直接用 `clean`。如果调用者要选“传文本”还是“先调用另一个动作取得文本”，在 `jr.yaml` 的 `exports.actions` 下替换原来的两行，保持缩进：

```yaml
    trim: {module: ./text.mjs#trim, readOnly: true}
    count: {module: ./text.mjs#count, slots: [/text]}
```

保留 `text.mjs` 的 `trim`，把 `count` 换成：

```js
export async function count({ text, clean = false }, ctx) {
  const value = await ctx.get(text);
  return (clean ? trim(value) : value).length;
}
```

将 `run: {$count: {text: {$trim: " JR "}}}` 存为 `nested.yaml`。预览时 `input.text` 仍是调用表达式。

`global-jr run nested.yaml` 应得到 `2`。重跑 `count.yaml` 仍应得到 `8`。

`slots` 用相对输入的 JSON Pointer 定位，槽外的动作形对象仍是数据。`ctx.get` 可取直接值或只读动作的结果。预览检查绑定和输入；取用时才求键、调用并按声明检查实际值。确认无副作用才标 `readOnly: true`。

要在预览时检查直接值的类型，给动作加输入 `schema`。结果约束如 `resultSchema: {type: integer}` 要等函数返回才能检查。见 `plugins/actions/docs/contracts.md`。

固定组合也可写成 YAML 动作：在 `exports.actions` 下加 `length: ./length.yaml`，在文件中写 `run: {$count: {text: {$input: {}}, clean: true}}`。

局部动作 `$input` 读取调用者输入。`global-jr run length " JR "` 的首项 `result` 应为 `2`。

## 让调用方选择实现

如果实参要到运行时才生成，用回调。例如先整理文本，再交给调用方选择的格式化动作。向 `text.mjs` 追加：

```js
export const a = text => "a:" + text;
export const b = text => "b:" + text;
export const route = ({text, via}, ctx) => ctx.call(via, trim(text));
```

在 `exports.actions` 下追加以下声明，约定 `/via` 接收和返回字符串：

```yaml
    a: ./text.mjs#a
    b: ./text.mjs#b
    route:
      module: ./text.mjs#route
      callbacks:
        /via: {schema: {type: string}, resultSchema: {type: string}}
```

1. 用 `global-jr show route --kind action --in .` 核对 `callbacks`。
2. 将 `run: {$route: {text: " JR ", via: {$a: {}}}}` 存为 `route.yaml`。
3. `global-jr preview route.yaml` 检查目标和空对象占位。`global-jr run route.yaml` 应得到 `"a:JR"`。只把 `$a` 换成 `$b` 再试，应得到 `"b:JR"`。

`ctx.call` 才传真实参数，实参和结果须满足双方契约。同一项中要传多份不同实参，给每份输入独立的回调位置，不在原位置换实参。完整规则见随版 `plugins/actions/docs/binding.md`。

## 跨项目复用

完成[嵌套调用](#把动作组合起来)后，在 `tools/` 旁新建 `app/`，在 `app/jr.yaml` 写 `plugins: {tools: ../tools/jr.yaml}`。进入 `app/`：

1. `global-jr deps tools --in .` 查来源，`global-jr show count --from tools --kind action --in .` 查提供方的动作。
2. `global-jr exec --in . --from tools -- size " JR " --clean` 得到 `2`。
3. 把 `run: {$tools.count: {text: {$tools.trim: " JR "}}}` 存为 `check.yaml`，预览并运行，也应得 `2`。
4. `global-jr show --in .` 返回 `[]`。省略 `exports` 和写 `exports: {}` 一样，绑定只给本项目用。

**要给下游提供命令时**，在 `app/jr.yaml` 末尾加一行 `exports: {cli: {length: tools#cli/size}}`。再查列表应只有 `length`，`jr length " JR " --clean` 仍得 `2`。

下游若写 `plugins: {app: ../app/jr.yaml}`，在下游根目录执行 `global-jr exec --in . --from app -- length " JR " --clean`，结果也是 `2`。
不能通过 `app` 调用 `$app.tools.count`。

提供方指定 `defaultAction: count` 时可用 `$tools` 调用。清单和命令树见随版 `docs/composition/exports.md`、`plugins/cli/README.md`。

## 接入已有程序

按随版 `docs/composition/commands.md` 挂载脚本可保留原用法。本地 `native` 动作可执行程序并解析 JSON；先核对程序、参数和读取范围。不可信输入须经适配函数校验；托管或打包须用 JS/TS 适配。

## 缺少依赖或需要交付时

先核对来源、联网、写入和执行授权。在使用方根目录执行：

- 恢复现有声明用 `global-jr install --in .`。**`global-jr install .` 会构建并在本机发布当前作者项目**。
- 接入本地工具用 `global-jr add ../tools --in .`，再用 `global-jr deps --in .` 核对别名。路径写明 `./` 或 `../`，裸名可能访问包源。
- JR 发行依赖用 `global-jr use stamp --source local --in .` 启用。更新或移除前用 `global-jr deps stamp --in .` 核对别名、来源和版本。`update` 省略目标会更新全部依赖。

在请求中组合随版管理动作时，`install`、`add`、`use`、`update`、`remove` 必须传 `in`（使用方目录）或 `global: true`，二选一。全局写入需单独授权。

从 `add` 的 `tools` 或 `use` 的 `releases` 取实际别名，用 `deps` 的 `alias` 查依赖，用 `show` 的 `from` 和 `name` 查原入口。

绑定和完整示例见随版 `docs/composition/tools.md`，恢复和包依赖见 `plugins/install/docs/dependencies.md`。

### 从作者项目交付

交付前在受信作者项目核对 `jr.yaml` 的 `commands`、输出目录和写入许可；构建可能执行代码。

需要组合动作或重新挂载命令树时查 `global-jr pack --help`；独立运行查 `global-jr build --help`；离线安装查 `global-jr bundle --help`。

按随版 `plugins/build/docs/artifacts.md` 和 `plugins/build/docs/package.md` 核对依赖与制品，排除凭据、用户设置和任务状态，再在独立使用方复测入口与资源。

## 从程序调用

Node.js 24.18+ ESM 项目可另装配套 `@just-run/runtime`。受信清单用 `@just-run/runtime/actions` 的 `openActions("./jr.yaml")`；用后关闭实例。

应用内调用和实例管理见完整发行版 `packages/runtime/README.md`、`packages/runtime/docs/lifecycle.md`。

用 `@just-run/runtime/service` 的 `connectService` 连接；具名实例可能按配置启动。保存目标和唯一 `id`，用 `call` 等结果或 `submit` 取回执；中断后在原服务 `query(id)` 查原号。

Python、Rust 客户端及身份、令牌要求见 `plugins/just-run/service/docs/clients/python-rust.md`。

## 选择执行和返回方式

通常本地运行即可；需要关窗续查或共享调度时才考虑服务。先确认服务受信且操作获授权；同一服务的用户可能查询和控制彼此的批次。已绑定的动作若服务不可用，先停下核对原因，勿退回本地重跑。

- **单个已绑定服务的动作**：用 `global-jr run --submit --id order-1 order.yaml` 取回执。请求只含单个 `run`，不能带 `variants`、`tasks` 或 `schedule`。上面的临时插件只有本地实现。
- **整批**：用 `global-jr batch submit --instance studio --connect-only --id order-1 jobs.yaml` 提交请求文件，须使用服务开放的动作名。

把 `studio`、`order-1` 和文件名换成获准的实例、未用过的提交号和实际请求文件。

跨进程传 JSON 值；嵌套调用或回调须整体部署组合。接管后退出客户端不会取消任务。选择目标与部署见随版 `docs/composition/invocation.md`。

### 按原号查结果

提交前保存目标、提交号和输入。附件须核对展开路径和用途，获准才加 `--inputs`；令牌只发给受信目标。提交中断时直接查原服务。

以下将 `studio` 和 `order-1` 换成原配置名和提交号，每次携带原连接及凭据选项：

```sh
global-jr service health --instance studio --connect-only
global-jr batch status --instance studio --connect-only order-1
```

`--connect-only` 防止按需启动；重启后核对 `health` 的进程 `instance`。核对回执 `id` 和已知的 `submissionId`；断线、无记录或认证失败不证明未受理，身份不符时停止，不换号重投。

`batch wait` 可等待，仍须逐项检查 `items[].status`：只有 `done` 取结果；`failed`、`cancelled` 也已结算。`paused` 查原因，`unconfirmed` 按原号核对外部受理。

续查和恢复见同版 `plugins/just-run/service/docs/requests/batches.md`、`plugins/just-run/service/docs/operations/recovery.md`。

### 同批前置关系

`tasks` 的项或 `variants` 可在托管请求中声明先后；关系不传值。例如在 `many.yaml` 顶层加以下内容，让 `cleaned` 等 `raw` 成功：

```yaml
schedule:
  relations:
    cleaned: {dependsOn: [raw]}
```

预览可核对 `dependsOn`；执行须由提供相同动作的服务整批接管。`observes` 改为等待确认结束，详见随版 `plugins/execution/docs/scheduling.md`。

### 控制和维护服务

先核对授权、原单和副作用，缺少同版规范时先取完整资料。整批停止会阻止尚未启动的清理项，查到 `cancelled` 才确认取消。重跑可能再次外发。

- **跨批控制**：保存操作号，回包丢失时按原号查。见 `plugins/just-run/service/docs/requests/batches.md` 和 `plugins/just-run/service/docs/requests/executions.md`。
- **共享资源**：按 `plugins/just-run/service/docs/operations/limits.md` 和 `plugins/execution/docs/context.md` 核对资源池和动作占用。外部受理不明时保存身份和意图，按原号核对；缓存不能代替持久回执。
- **实例管理**：只查现有实例时加 `--connect-only`。身份不符、认证失败或超时时停止，不另起服务。部署、换版、改序和恢复先核对目标与回退办法。
  见 `plugins/just-run/service/docs/operations/instances.md`、`plugins/just-run/service/docs/operations/management.md` 和 `plugins/just-run/service/docs/operations/recovery.md`。
- **项目与事件**：接入会加载实现并可能立即触发规则。先核对服务、来源、请求正文和授权。按 `plugins/just-run/service/docs/operations/attachments.md` 预览并批准，订阅与上报见 `plugins/just-run/service/docs/operations/events.md`。
