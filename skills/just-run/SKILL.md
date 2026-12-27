---
name: just-run
description: 用 Just Run（jr）查找、调用命令和动作，编写插件与 YAML 请求，批量调用、嵌套、替换回调或跨项目复用。也用于选择本地或托管执行、按原号查单。
---

# 用 JR 查找、调用和组合命令与动作

**命令**面向终端，**动作**接收一个 JSON 值并返回结果。先[查已有入口](#查动作和命令来源)，缺少时再[用函数提供两种入口](#给函数加入口)。

[预览并运行](#调用已有动作) · [批量调用](#复用输入和批量调用) · [嵌套与回调](#把动作组合起来) · [跨项目复用](#跨项目复用) · [中断后查原单](#按原号查结果) · [随版资料](#按任务查完整安装目录)

## 选对目录和入口

已有命令可直接自检。只有 `just-run.min.mjs` 也能试跑本地示例。准备 Node.js 24.18+，核验文件来源，在文件所在目录新开 Bash 会话：

```bash
jrEntry="$PWD/just-run.min.mjs"
jr() { JR_INVOKED_AS=jr node "$jrEntry" "$@"; }
global-jr() { JR_INVOKED_AS=global-jr node "$jrEntry" "$@"; }
```

PowerShell 临时会话设 `$jrEntry = (Resolve-Path ./just-run.min.mjs).Path`。
把 `$env:JR_INVOKED_AS` 设为 `'jr'` 或 `'global-jr'`，用 `node $jrEntry` 代替对应命令名。

用 `global-jr check` 核对 `ok: true` 和入口 `entry`，`global-jr skill` 取本版原文。定制环境先查 `global-jr --help`。

## 查动作和命令来源

`jr` 向上找最近的 `jr.yaml`。有 `defaultCli` 时直接写子命令，否则先写根命令名。找不到项目才用全局环境，缺命令不回退。
`global-jr` 选全局命令，**操作对象由命令决定**。在使用方根目录查声明，以下查询不加载业务模块：

| 要确认什么 | 命令 | 观察结果 |
| --- | --- | --- |
| 不知道入口名 | `global-jr search count --in .` | 按名称或描述查本层和直接依赖的插件、公开动作和根命令 |
| 只找插件 | `global-jr search --kind plugin --in .` | 仅有模块的插件也能找到。用 `global-jr show <插件名> --kind plugin --in .` 查概况和阅读入口 |
| 本层公开了什么 | `global-jr show --in .` | 按 `kind`、`name` 和 `provider` 选入口 |
| 动作怎样调用 | `global-jr show count --kind action --in .` | 按实际声明看 `schema`、`examples`、`slots`、`callbacks` 和 `resultSchema` |
| 直接依赖提供什么 | `global-jr deps --in .` | 用 `global-jr deps <别名> --in .` 查入口和插件首页 |
| 私有绑定与部署 | `global-jr inspect --in .` | 看展开后的 `plugins` 和 `deployment` |

`--in .` 选当前目录的清单。用 `global-jr` 时，`deps`、`search`、`show`、`exec` 默认查全局；`inspect`（未给文件）、`preview` 和 `run` 默认找最近的项目。

若 `images` 表示图片数，`global-jr search --in . --kind action --match '{"images":6}'` 查声明支持 6 张图的动作。
加 `--status unknown` 单查信息不足的动作。搜索不校验实参，动作也不继承插件的能力或样本。

1. 按命中的 `name` 和 `kind` 用 `show` 核对契约和示例。有 `alias` 时加 `--from <别名>`，保留搜索时的目录和临时版本。
2. 入口用法看 `docs`。若省略，保留选源参数，用 `global-jr show <provider> --kind plugin` 查插件的 `documentation`。
   两者的 `status` 为 `available` 时读 `entry` 指向的文件，有章节时用 `link` 跳转。

结构化命令用 `--help` 查参数，`--help=cli` 看命令行示例。脚本自行处理帮助参数，先确认来源和执行授权。
全局管理命令优先，重名时用 `global-jr exec --from <别名> -- <根命令名> [参数...]`。

## 给函数加入口

在获准的工作区新建并进入空目录 `tools/`。在 `text.mjs` 写两个函数。动作可返回 JSON 值或解析为该值的 Promise：

```js
export const trim = text => text.trim();
export const count = ({ text, clean = false }) => (clean ? trim(text) : text).length;
```

新建 `jr.yaml`。插件和入口各用 `description` 写用途和限制。CLI 按实际路径、签名、选项、描述和 `examples` 生成命令树帮助。
模块路径相对声明文件，`#` 选择具名导出，默认导出只写路径。确认无副作用才标 `readOnly: true`，供嵌套取值。

```yaml
name: text-tools
description: 清理文本空白并统计长度
exports:
  actions:
    trim: {module: ./text.mjs#trim, description: 去掉字符串首尾空白, readOnly: true}
    count:
      module: ./text.mjs#count
      description: 返回 text 的长度，clean 为 true 时先去掉首尾空白
      examples: [{text: "Just Run"}]
  cli:
    size <text> [--clean]:
      description: 统计文本长度，默认保留首尾空白
      options:
        clean: {type: boolean, description: 计数前去掉首尾空白}
      call: $count
      examples: [{text: " JR ", clean: true}]
```

1. `global-jr show --in .` 列出动作 `trim`、`count` 和命令 `size`。`global-jr show size --in .` 的 `binding.action` 是 `count`。
2. `jr size --help` 显示用途、选项和参数对象示例。`jr size --help=cli` 给出 `jr size " JR " --clean`，执行后直接输出 `2`。

## 调用已有动作

**预览也可能执行模块顶层代码**。只用受信清单、配置和实现。核对写入与外发授权，有 `deployment` 先看[托管边界](#选择执行和返回方式)。
在使用方根目录（此处为 `tools/`），把选项放在文件名或动作名前。确认后只把 `preview` 换成 `run`。

- **字符串**：`global-jr preview trim " JR "` 传动作名（不加 `$`）和原样字符串。`global-jr run trim " JR "` 的首项 `result` 为 `"JR"`。
- **任意 JSON 值**：将 `run: {$count: {text: "Just Run"}}` 存为 `count.yaml`，`run` 下只写一次调用。
  1. `global-jr preview count.yaml` 核对 `action: count`、`input.text` 为 `"Just Run"` 和输入来源 `sources`。
  2. `global-jr run count.yaml` 返回 `[{"id":"default","result":8}]`。用 `global-jr run -` 可从标准输入读整份请求。

在上一级目录用 `global-jr preview --in tools tools/count.yaml`。`--in` 选清单，不切换工作目录。请求文件相对工作目录；选全局动作用 `--global`。

## 复用输入和批量调用

回到 `tools/`，每份请求先预览再运行。按批内唯一的 `id` 取 `result`。书写顺序不保证执行顺序，也不传递结果。

**只换参数**：存为 `many.yaml`。`variants` 各项用对象覆盖对象模板，模板本身不执行。`raw` 得 `4`，`cleaned` 得 `2`。

```yaml
run: {$count: {text: " JR "}}
variants: {raw: {}, cleaned: {clean: true}}
```

**逐项选动作**：用 `tasks` 代替顶层 `run` 和 `variants`。保存为 `tasks.yaml`，`title` 得 `"JR"`，`length` 得 `2`。

```yaml
defs: {base: {text: " JR "}}
tasks:
  - id: title
    run: {$trim: {$ref: '#/defs/base/text'}}
  - id: length
    run: {$count: {$merge: [{$ref: '#/defs/base'}, {clean: true}]}}
```

`$ref` 在执行前按路径取当前请求的数据。`$merge` 从左到右递归合并普通对象，数组和标量整体替换。两者各自独占一个对象。

## 把动作组合起来

给标题加书名号，让调用方决定文字来源和大小写。向 `tools/text.mjs` 追加：

```js
export const upper = text => text.toUpperCase();
export const lower = text => text.toLowerCase();
export async function title({ text, via }, ctx) {
  const value = await ctx.get(text);
  const name = via ? await ctx.call(via, value) : value;
  return "《" + name + "》";
}
```

在 `tools/jr.yaml` 的 `exports.actions` 下与 `count` 同级添加：

```yaml
    upper: ./text.mjs#upper
    lower: ./text.mjs#lower
    title:
      module: ./text.mjs#title
      slots: [/text]
      callbacks:
        /via: {schema: {type: string}, resultSchema: {type: string}}
```

在 `tools/` 用 `global-jr show title --kind action --in .` 查 `slots` 和 `callbacks`。两者用相对输入的 JSON Pointer 标出槽位，槽外同形对象仍是数据。

**嵌套取值**：将 `run: {$title: {text: {$trim: " Jr "}}}` 存为 `nested.yaml`。预览的 `input.text` 仍是调用表达式。
运行时 `ctx.get` 才取只读动作的结果。此例和直接传 `text: Jr` 都得到 `"《Jr》"`。

**运行时传参**：在 `route.yaml` 指定回调：`run: {$title: {text: {$trim: " Jr "}, via: {$upper: {}}}}`。

1. `global-jr preview route.yaml` 检查目标和空对象占位。`ctx.call` 才传实参，输入和结果须满足双方契约。同一项内的不同实参各用独立回调位置。
2. `global-jr run route.yaml` 得 `"《JR》"`。只把 `$upper` 换成 `$lower` 再预览、运行，结果变为 `"《jr》"`。

**固定组合**：在 `exports.actions` 加 `heading: ./heading.yaml`。`heading.yaml` 写 `run: {$title: {text: {$input: {}}}}`。
`$input` 取调用者输入。`global-jr run heading Jr` 得 `"《Jr》"`。

## 跨项目复用

只需[最初的两个文件](#给函数加入口)。在 `tools/` 旁新建 `app/`，在 `app/jr.yaml` 写 `plugins: {tools: ../tools/jr.yaml}`。进入 `app/`：

1. `global-jr search count --kind action --in .` 找到 `alias: tools` 的动作。`global-jr show --in .` 返回 `[]`：本项目可以用，尚未向下游公开。
2. `global-jr show count --from tools --kind action --in .` 返回 `name: tools.count`。
3. 将 `run: {$tools.count: {text: " JR ", clean: true}}` 存为 `check.yaml`，预览、运行得 `2`。同一依赖的嵌套动作和回调也加 `tools.` 前缀。
4. `global-jr exec --in . --from tools -- size " JR " --clean` 输出 `2`。`--from` 填直接依赖别名，`--` 后写提供方的根命令名和参数。

**向下游公开命令**：在 `app/jr.yaml` 末尾另加 `exports: {cli: {length: tools#cli/size}}`。再查列表应只有 `length`。
`jr length --help=cli` 给出 `jr length " JR " --clean`，执行仍得 `2`。

在同级新建下游目录，进入后在 `jr.yaml` 写 `plugins: {app: ../app/jr.yaml}`。
`global-jr exec --in . --from app -- length " JR " --clean` 输出 `2`。只挂命令不能调用 `$app.tools.count`。

## 选择执行和返回方式

`run` 默认等结果。示例在本地执行；已绑定服务的动作由实例执行，实例可能按配置启动。服务不可用时先查原因，勿改在本地重跑。跨进程只传 JSON 值，保留嵌套或回调须整体部署组合。

普通用户可查询和控制同服务的其他批次，只在同一数据授权范围内共用。跨机用 HTTPS，令牌只发给受信目标。核准附件路径与用途后才加 `--inputs`。

只取回执时二选一。提交前核实授权，保存目标、输入和唯一提交号，用实际值替换示例：

- **单项**：`global-jr run --submit --id order-1 order.yaml`。`deployment` 选实例，限单个 `run`，不带 `variants`、`tasks` 或 `schedule`。
- **整批**：`global-jr batch submit --instance studio --connect-only --id order-1 jobs.yaml`。用服务开放的动作名。有前置关系须整批托管。

### 按原号查结果

接管后退出客户端不取消任务。中断后沿用原目标、凭据选项和提交号。查具名实例加 `--connect-only` 防止按需启动：

1. `global-jr service health --instance studio --connect-only` 核对进程身份 `instance`，重启后重新确认。
2. `global-jr batch status --instance studio --connect-only order-1` 核对 `id` 和已知的 `submissionId`。

身份不符就停止。断线、认证失败或无记录都不能证明未受理，**不要换号重投**。
`batch wait` 返回后仍查 `items[].status`：只取 `done` 的结果；`failed`、`cancelled` 也已结算。`paused` 查原因，`unconfirmed` 按原号核对外部受理。

整批停止会阻止未启动的清理项，查到 `cancelled` 才确认取消；重跑可能再次外发。跨批控制另存操作号并凭它续查。

## 按任务查完整安装目录

从完整安装版 `global-jr check` 返回的 `readme` 所在目录查。缺页先取同版资料。凭据只走获准的设置或环境变量，不写入示例、清单或日志。

| 要做什么 | 本版入口 |
| --- | --- |
| 筛选入口、查依赖和制品来源 | `plugins/just-run/project/docs/search.md`、`plugins/just-run/project/docs/query.md` |
| 查设置 | `plugins/settings/README.md` |
| 选输入来源、写请求、查同批前置关系 | `plugins/local/README.md`、`plugins/dsl/docs/requests.md`、`plugins/execution/docs/scheduling.md` |
| 绑定动作、校验输入输出 | `plugins/actions/docs/binding.md`、`plugins/actions/docs/contracts.md` |
| 声明插件、公开入口、挂载命令 | `docs/composition/manifest.md`、`docs/composition/exports.md`、`docs/composition/commands.md` |
| 写命令帮助和示例 | `plugins/cli/README.md` |
| 从 Node 或 Python、Rust 调用 | `packages/runtime/README.md`、`plugins/just-run/service/docs/clients/python-rust.md` |
| 选择执行方、查回执 | `docs/composition/invocation.md`、`plugins/just-run/service/docs/requests/batches.md` |

- **外部程序**：`native` 仅用于本地受信参数。外部输入须校验参数和路径，托管或打包用 JS/TS 适配。
- **依赖**：按 `plugins/install/README.md` 核对来源及联网、执行、写入授权。省略 `--in` 管理全局依赖，须另获授权。
  `global-jr install --in .` 恢复依赖，`global-jr install .` 构建并在本机发布。`update` 省略目标更新全部依赖。
- **交付**：按 `plugins/build/README.md` 选制品。构建可执行作者代码，核对 `commands` 和输出目录，排除凭据、用户设置和任务状态，在独立使用方复测。
- **服务**：接入可能立即触发规则，按 `plugins/just-run/service/README.md` 预览并核准来源和请求。
  换版与恢复前查 `plugins/just-run/service/docs/operations/recovery.md` 核对兼容性、备份和回退办法。
