# 复用依赖管理和命令分派

Manager 在选定环境中查找插件、公开动作和根命令，也能按直接依赖别名分派命令。已经选定命令树，只需解析参数、生成帮助和调用函数时，用 [CLI](../cli/README.md)。

## 选择入口

| 在哪里用 | 从哪里开始 |
| --- | --- |
| 终端 | 用 `global-jr` [按需求找工具](docs/search.md)、[查依赖和入口](docs/query.md)、[按别名运行原命令](docs/query.md#调用直接依赖的命令)或[管理依赖](../install/README.md) |
| JR 请求 | 绑定完整安装目录的管理清单，[查询依赖](#在请求中查询依赖)、[写入依赖或管理链接](#指定写入目标)。这份清单只交付管理动作，不含命令树、`exec` 或 `invoke` |
| 同版源码 | [准备源码依赖](#准备源码依赖)后，从 Node 导入 `@just-run/manager`，或绑定源码包的 `jr.yaml` 复用命令树和[分派动作](#从源码调用依赖命令) |

已知清单绝对路径，只想查入口、说明或引用时，可直接用 [Declarations](../declarations/README.md)。已有一个候选的生效声明，只需判断是否符合条件时，用 [Capabilities](../capabilities/README.md)。

## 在请求中查询依赖

按[随版工具动作](../README.md#组合随版工具动作)绑定 `manage`。在使用方根目录把下例保存为 `lookup.yaml`，运行 `global-jr run lookup.yaml`：

```yaml
run: {$manage.deps: {in: ., alias: manage}}
```

首项回执的 `result.directory` 应指向管理清单所在目录。下表的查询动作都应出现在 `result.entries` 中，可在只读槽位用 `ctx.get` 查询，失败时抛错。

若还绑定了[笔记工具](docs/query.md#试一次命令和动作) `book`，可换用以下输入。同名 Node 函数接收相同的对象，直接返回[查询结果](docs/query.md#读取查询结果)。

| 动作 | 输入示例 | 返回值 |
| --- | --- | --- |
| `$manage.deps` | `{in: ., alias: book}` | 直接依赖的来源、版本、目录和入口；省略 `alias` 返回列表 |
| `$manage.search` | `{in: ., text: count}` | [按名称、说明和能力声明查找](docs/search.md)，默认同查插件、公开动作和根命令；每项的 `show` 可直接用于点查 |
| `$manage.show` | `{in: ., from: book, name: notebook, kind: plugin}` | `book` 绑定的 `notebook` 插件概况、入口列表和本版说明 |
| `$manage.show` | `{in: ., from: book, name: count, kind: action}` | `book.count` 的契约；省略 `name` 返回列表，省略 `from` 查本层 |
| `$manage.show` | `{in: ., from: book, name: notes, path: "title format"}` | 子命令的参数、示例和来源；`path` 是一个字符串 |
| `$manage.inspect` | `{in: .}` 或 `{file: ../command-tree/jr.yaml}` | [展开后的清单](docs/query.md#读取展开后的清单)，含私有绑定和作者命令 |

- **指定环境**：本地传 `in`，全局传 `global: true`，二选一。相对路径从工作目录算起。临时选版看 [search](docs/search.md#限定范围) 或 [show](docs/query.md#选择查询范围) 各自的参数。
- **省略环境**：`deps`、`search` 和 `show` 沿用当前命令环境。独立 Node 进程没有命令环境时，向上找最近的清单，找不到才选全局。`inspect` 默认只找最近的清单。
- **直接指定来源**：`deps` 或 `show` 用 `source` [查发行源](docs/query.md#查询发行源)（HTTPS 会联网），`show` 用 `artifact` [查制品](docs/query.md#查询交付的命令和来源)，`inspect` 用 `file` 读文件。此时不能再传 `in` 或 `global`。

## 指定写入目标

下表的动作和 Manager 同名函数都必须传 `in: <使用方目录>` 或 `global: true`，二选一。`global: false` 无效。
`in` 不能指向全局目录，包括通过目录链接指向它。确认[获准写入全局](../install/README.md#获得写入授权后选入口)后，去掉 `in`，改传 `global: true`。

| 动作 | 本地输入示例 | 效果 |
| --- | --- | --- |
| `$manage.install` | `{in: ., frozenLockfile: true}` | [按锁恢复](../install/docs/dependencies.md#恢复已有依赖)；`frozenLockfile` 只用于不带 `target` 的恢复 |
| `$manage.install` | `{in: ., target: stamp, source: local}` | [预取发行版](../install/docs/releases.md#预取发行版)；改传包别名时须去掉 `source`，且可能换版 |
| `$manage.add` | `{in: ., target: ../command-tree}` | [接入受信目录或包](../install/docs/dependencies.md#直接使用源码和包) |
| `$manage.use` | `{in: ., target: stamp, source: local}` | [启用发行依赖](../install/docs/releases.md#按名称安装)并写锁 |
| `$manage.update` | `{in: ., target: stamp}` | [按约束更新](../install/docs/releases.md#持久切换)；`latest: true` 允许越界，省略 `target` 更新全部 |
| `$manage.remove` | `{in: ., target: stamp}` | [移除绑定](../install/docs/dependencies.md#移除依赖与处理失败)，保留原作者目录 |

`in` 选使用方，`target` 选依赖。**给 `install` 或 `use` 传 `target: .` 会构建并在本机发布作者项目**，只对获准执行的[受信源码](../install/docs/releases.md#从作者目录安装)这样做。

动作返回[安装结果](../install/docs/dependencies.md#核对安装结果)，失败抛错。要把返回的别名交给下一步，见[接入后按别名查询](../../docs/composition/tools.md#接入后按别名查询)。

**全局发行别名换源**：`$manage.switchSource` 和同名函数按 [Install 的换源步骤](../install/README.md#从-node-更换全局发行源)传参，每步都要另加 `global: true`，不接受 `in`。`projects` 只列要核对的项目根目录。

先用 `$manage.deps` 和 `$manage.inspect`（均传 `global: true`）[核对别名和来源](../install/docs/releases.md#核对别名和来源)。下例只为全局别名 `engine` 准备发行版 `just-run`：

```yaml
run: {$manage.switchSource: {global: true, alias: engine, prepare: just-run@0.4.0, source: mirror}}
```

用 `result.candidate` 预览；获准后把本次预览的 `result.token` 传给 `confirm`。[切回](../install/docs/releases.md#确认与切回)用成功返回的 `result.rollback` 重新预览。

**全局链接**：例如[笔记工具](../install/docs/commands.md#管理独立命令)已全局接入，获准建链后用 `run: {$manage.link: {target: notes}}`，核对 `result.file`、`result.names` 和 `result.inPath`。
只撤链接时换为 `$manage.unlink`。两者都按命令名操作，失败抛错。

为源码或包建链时，完整安装的管理动作固定使用动作提供方的 JR。未固定入口的动作和命令用[当前宿主声明的全局入口](../launcher/README.md#让源码和制品共用启动策略)。缺少入口时，可用目标安装的 `global-jr link notes`，或[直接调用 Install](../install/docs/commands.md#从请求或-node-宿主管理链接)。

要让新链接[跟随受管默认版](../install/docs/commands.md#让短命令跟随默认版)，从受管全局入口执行 `global-jr --jr-follow link notes`。`--jr-follow` 是启动参数，不是 `$manage.link` 的输入。
查看、切换和回退宿主用独立的 [`jr-admin`](../launcher/docs/managed.md)，管理动作的 `in` 和 `global` 仍只选使用方。

调整用户 PATH 用 [`setup`](../install/docs/commands.md#选择路径配置)。链接和 PATH 分别授权，三个动作都不接受 `in`。临时 `JR_HOME` 不隔离用户 PATH 或默认启动文件。

## 准备源码依赖

用 Node.js 24.18+ [单独消费源码](../../docs/development/setup.md#单独消费源码入口)时，查入口和分派独立脚本只需 Manager 的生产依赖。
各包按锁恢复后，核对两条可选链接：Declarations 要能解析 `@just-run/cli`，CLI 要能解析 `@just-run/contracts`。

在 Manager 源码目录运行以下 ES 模块，无需安装全局 JR：

```js
import { deps, inspect, show } from "@just-run/manager";

console.log(await deps({ in: "." }));
console.log((await inspect({ in: "." })).plugins.cliShow);
const action = await show({ in: ".", name: "show", kind: "action" });
console.log(action.name, action.readOnly);
```

依次得到 `[]`、`./index.ts#cliShow` 和 `show true`。源码清单的 `plugins` 绑定内部函数，所以直接依赖列表为空。`kind` 区分同名命令和只读动作。

### 哪些操作还要补依赖

独立脚本由 Node 启动，脚本自己准备依赖。下表列出 Manager 的可选 peer。按实际操作组合，例如从命令树管理设置，同时需要 Local 和 Settings。

| 需要的操作 | Manager 需能导入 | 还要核对什么 |
| --- | --- | --- |
| 分派命令树或 YAML 请求 | `@just-run/local` | 运行命令树时 Local 要能解析 `@just-run/cli`；调用动作或执行请求时 DSL 要能解析 `@just-run/execution/policy` |
| 运行顶层 `commands` 中的作者命令 | `@just-run/build` | 由 [Build](../build/README.md#在-jr-中使用) 调用 `@just-run/local/requests` 执行请求 |
| 管理依赖 | `@just-run/install` | [从受信作者目录安装](../install/docs/releases.md#从作者目录安装)还需要 Build，直接构建并在本机发布 |
| 用 [settings.yaml](settings.yaml) 的命令树[管理设置](../settings/README.md) | `@just-run/settings` | Declarations 要能解析 `@just-run/settings/schema`。`--in` 选声明，`--scope` 选写入层 |

## 从源码调用依赖命令

在[计数示例](docs/query.md#试一次命令和动作)的 `app/` 中，将以下对象传给源码动作 `exec` 或 Node 函数 `exec`，运行受信依赖的原命令：

```json
{"in":".","from":"book","command":"notes","args":["count","  Notes  "]}
```

`from` 是直接依赖别名，`command` 是提供方的根命令名。`args` 必须是字符串数组，没有后续参数也传 `[]`。可选的 `in` 和 `version` 按[命令的选源规则](docs/query.md#选择查询范围)填写。`exec` 不接受 `global`。

要按当前命令环境分派，用 `invoke`。在同一 `app/` 的独立 Node 进程中，`invoke({args: ["peek", "count", "  Notes  "]})` 按使用方的公开名执行。

两个例子都返回 `{"stdout":"5\n","stderr":"","exitCode":0}`。**检查 `exitCode` 判断成败**：分派出错也会返回终端结果，诊断在 `stderr`。独立脚本直接继承标准流，输出不再收集进返回对象。
