# 复用依赖管理和命令分派

在使用方根目录用 `global-jr deps --in .` 查直接依赖，用 `global-jr show --in .` 查本层公开入口。即使公开列表是 `[]`，也可以用 [`exec` 按别名运行依赖命令](docs/query.md#调用直接依赖的命令)。

## 选择入口

- **在终端操作**：用默认的 [`global-jr`](../launcher/README.md#临时使用两个命令) [查声明和运行命令](docs/query.md)或[管理依赖](../install/README.md)。
- **在请求中复用**：用[随版管理动作](#在请求中查询依赖)查声明、[写入依赖](#指定写入目标)或管理链接。完整 JR 的管理动作清单不提供命令树、`exec` 或 `invoke` 动作。
- **从源码调用**：[准备依赖](#准备源码依赖)后，可以从 Node 导入 `@just-run/manager`，也可以绑定本插件源码目录的 `jr.yaml`，复用命令树和[分派动作](#从源码调用依赖命令)。管理设置另选 [settings.yaml](settings.yaml) 的 `settings`；`--in` 选择设置声明，写入层由 `--scope` 指定。

**分派和解析参数是两件事。** Manager 按环境和公开名选择入口，也能直接启动脚本。已选定结构化命令树，只需解析参数、生成帮助并调用函数时，用 [CLI](../cli/README.md)。

## 在请求中查询依赖

按[随版工具动作](../README.md#组合随版工具动作)把完整安装目录里的管理清单绑定为 `manage`。在使用方根目录把下例保存为 `lookup.yaml`，运行 `global-jr run lookup.yaml`：

```yaml
run: {$manage.deps: {in: ., alias: manage}}
```

首项的 `result.directory` 应指向管理动作清单所在目录，`result.entries` 中应有 `deps`、`show` 和 `inspect`。这三个查询动作也可放入只读槽位，用 `ctx.get` 取结果。查询失败会抛错。

若使用方还绑定了[笔记工具](docs/query.md#试一次命令和动作) `book`，可以改用以下输入：

| 动作 | 输入示例 | 返回值 |
| --- | --- | --- |
| `$manage.deps` | `{in: ., alias: book}` | 直接依赖的来源、版本、目录和入口；省略 `alias` 返回列表 |
| `$manage.show` | `{in: ., from: book, name: count, kind: action}` | `book.count` 的契约；省略 `name` 返回摘要列表，省略 `from` 查本层公开入口 |
| `$manage.show` | `{in: ., from: book, name: notes, path: "title format"}` | 原命令树中 `title format` 的参数、示例和来源；`path` 是一个字符串 |
| `$manage.inspect` | `{in: .}` 或 `{file: ../command-tree/jr.yaml}` | [展开后的清单](docs/query.md#读取展开后的清单)，含私有绑定和作者命令 |

查本地用 `in`，查全局用 `global: true`，不能并用。都省略时，`deps` 和 `show` 沿用当前命令环境；在没有命令环境的 Node 进程中，从工作目录向上找清单，找不到才用全局。`inspect` 不传目标时只找最近的清单。

用 `source` [查发行源](docs/query.md#查询发行源)、用 `show` 的 `artifact` [查制品](docs/query.md#查询交付的命令和来源)或用 `inspect` 的 `file` 读清单时，不能再传 `in` 或 `global`。HTTPS 源会联网。`from`、`kind`、`path` 和 `version` 沿用[命令的查询规则](docs/query.md#选择查询范围)，同名多项见[读取查询结果](docs/query.md#读取查询结果)。

## 指定写入目标

以下动作必须传 `in: <使用方目录>` 或 `global: true`，二选一。不能用 `global: false` 代替目录，也不能让 `in` 指向全局目录。全局写入须单独授权。

| 动作 | 本地输入示例 | 效果 |
| --- | --- | --- |
| `$manage.install` | `{in: ., frozenLockfile: true}` | [按锁恢复](../install/docs/dependencies.md#恢复已有依赖)；`frozenLockfile` 只用于不带 `target` 的恢复 |
| `$manage.install` | `{in: ., target: stamp, source: local}` | [预取发行版](../install/docs/releases.md#预取发行版)；包别名和作者目录的效果不同 |
| `$manage.add` | `{in: ., target: ../notebook}` | [接入受信目录或包](../install/docs/dependencies.md#直接使用源码和包) |
| `$manage.use` | `{in: ., target: stamp, source: local}` | [启用发行依赖](../install/docs/releases.md#按名称安装)并写锁 |
| `$manage.update` | `{in: ., target: stamp}` | [按约束更新](../install/docs/releases.md#持久切换)；`latest: true` 允许越界，省略 `target` 更新全部 |
| `$manage.remove` | `{in: ., target: stamp}` | [移除绑定](../install/docs/dependencies.md#移除依赖与处理失败)，不删除原作者目录 |

动作直接返回[安装结果](../install/docs/dependencies.md#核对安装结果)，参数不合法或操作失败时抛错。要把接入结果交给下一步，见[接入后按别名查询](../../docs/composition/tools.md#接入后按别名查询)。

管理全局命令另用 [`link`、`unlink`](../install/docs/commands.md#从请求或-node-宿主管理链接) 和 [`setup`](../install/docs/commands.md#选择路径配置)，都不接受 `in`。

## 准备源码依赖

用 Node.js 24.18+ [单独消费源码](../../docs/development/setup.md#单独消费源码入口)时，按各包的锁恢复同版依赖。`deps`、`show` 和 `inspect` 只需 Manager 的生产依赖。手动链接时，导入 Manager 就要求 `@just-run/declarations` 能解析 `@just-run/cli`，后者也要能解析 `@just-run/contracts`。

在 Manager 源码目录用 Node 运行以下 ES 模块，不必先安装 `jr` 命令：

```js
import { deps, inspect, show } from "@just-run/manager";

console.log(await deps({ in: "." }));
console.log((await inspect({ in: "." })).plugins.cliShow);
const action = await show({ in: ".", name: "show", kind: "action" });
console.log(action.name, action.readOnly);
```

依次得到 `[]`、`./index.ts#cliShow` 和 `show true`。源码清单在 `plugins` 绑定的是内部函数，不是直接依赖；同名的公开命令和只读动作则可用 `kind` 区分。

按选用的入口给 Manager 提供相应的包。独立脚本由 Node 直接启动，脚本自己准备依赖。分派结构化命令或 YAML 请求需要 `@just-run/local`。安装依赖、运行作者命令、管理设置还要分别提供 `@just-run/install`、`@just-run/build`、`@just-run/settings`。

完整的 [Launcher](../launcher/README.md) 选择了这四项。管理设置时，Declarations 也须能解析 `@just-run/settings/schema`。

## 从源码调用依赖命令

在[计数示例](docs/query.md#试一次命令和动作)的 `app/` 中，命令 `global-jr exec --in . --from book -- notes count "  Notes  "` 对应以下输入。把对象传给源码动作 `exec` 或同名的 Node 函数：

```json
{"in":".","from":"book","command":"notes","args":["count","  Notes  "]}
```

`from` 是直接依赖别名，`command` 是提供方的根命令名。`args` 必须是字符串数组，没有后续参数也传 `[]`。另可传 `in` 和 `version`，按[命令的选源与转交规则](docs/query.md#调用直接依赖的命令)填写。`exec` 不接受 `global` 字段。

这个结构化命令返回 `{"stdout":"5\n","stderr":"","exitCode":0}`。**检查 `exitCode` 判断成败**：分派出错也会返回终端结果，诊断在 `stderr`。独立脚本直接继承标准流，输出不再收集到返回对象里。

要按当前命令环境分派，而不点名依赖，用 `invoke`。例如在同一 `app/` 的独立 Node 进程中，`invoke({args: ["peek", "count", "  Notes  "]})` 按使用方的公开名执行。JR 默认根命令树也把未匹配子命令的参数交给 `invoke`。要执行一份请求文件，改用 [Local 的 `run`](../local/README.md)。
