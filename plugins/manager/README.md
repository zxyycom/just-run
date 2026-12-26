# 复用依赖管理和命令分派

在使用方根目录用 `global-jr deps --in .` 查直接依赖，用 `global-jr show --in .` 查[公开入口](query.md)。接入依赖不等于公开它的入口。

## 选择入口

- **在终端操作**：用默认的 `global-jr` [按别名运行命令](../../docs/projects/commands.md#调用直接依赖的命令)或[安装项目](../../docs/installation/start.md#安装项目)。
- **在请求中复用**：将[完整发行版的管理动作](../README.md#组合随版工具动作)绑定为 `manage`。随版动作清单不提供命令树或 `exec` 动作。
- **从源码组合命令**：[准备依赖](#准备源码依赖)后，用 `plugins/manager/jr.yaml` 的命令树和[分派动作](#从源码调用依赖命令)。设置命令另选 [settings.yaml](settings.yaml) 的 `settings`。`--in` 只选设置声明，写入层由 `--scope` 指定。

## 在请求中查询依赖

在绑定了 `manage` 的项目根目录，将下面的请求保存为 `lookup.yaml`，运行 `global-jr run lookup.yaml`：

```yaml
run: {$manage.deps: {in: ., alias: manage}}
```

回执中的 `result.directory` 应指向管理动作清单所在目录，`result.entries` 列出公开动作。

查询动作也可放入只读槽位，用 `ctx.get` 取结果。查本地或全局环境时，建议显式传 `in` 或 `global: true`。以[笔记工具](query.md#试一次命令和动作)为例：

| 动作 | 输入示例 | 返回值 |
| --- | --- | --- |
| `$manage.deps` | `{in: ., alias: book}` | 直接依赖的来源、版本、目录和入口；省略 `alias` 返回列表 |
| `$manage.show` | `{in: ., from: book, name: count, kind: action}` | `book.count` 的契约；省略 `name` 返回摘要列表，省略 `from` 查本层公开入口 |
| `$manage.inspect` | `{in: .}` 或 `{file: ../app/jr.yaml}` | 展开后的清单，含私有绑定和作者命令 |

用 `source` [查发行源](query.md#查询发行源)、用 `show` 的 `artifact` [查制品](query.md#查询交付的命令和来源)或用 `inspect` 的 `file` 读清单时，不能再传 `in` 或 `global`。HTTPS 源会联网。

`path`、`version` 沿用[命令的查询规则](query.md#选择查询范围)，同名多项见[读取查询结果](query.md#读取查询结果)。

## 指定写入目标

以下动作必须传 `in: <使用方目录>` 或 `global: true`，二选一。不能用 `global: false` 代替目录，也不能让 `in` 指向全局目录。全局写入须单独授权。

| 动作 | 本地输入示例 | 效果 |
| --- | --- | --- |
| `$manage.install` | `{in: ., frozenLockfile: true}` | [按锁恢复](../install/dependencies.md#恢复已有依赖)；`frozenLockfile` 只用于不带 `target` 的恢复 |
| `$manage.install` | `{in: ., target: stamp, source: local}` | [预取发行版](../install/releases.md#预取发行版)；包别名和作者目录的效果不同 |
| `$manage.add` | `{in: ., target: ../notebook}` | [接入受信目录或包](../install/dependencies.md#直接使用源码和包) |
| `$manage.use` | `{in: ., target: stamp, source: local}` | [启用发行依赖](../install/releases.md#按名称安装)并写锁 |
| `$manage.update` | `{in: ., target: stamp}` | [按约束更新](../install/releases.md#持久切换)；`latest: true` 允许越界，省略 `target` 更新全部 |
| `$manage.remove` | `{in: ., target: stamp}` | [移除绑定](../install/dependencies.md#移除依赖与处理失败)，不删除原作者目录 |

动作直接返回[安装结果](../install/dependencies.md#核对安装结果)，参数不合法或操作失败时抛错。要把接入结果交给下一步，见[接入后按别名查询](../../docs/installation/start.md#在请求中组合管理动作)。

管理全局命令另用 [`link`、`unlink`](../install/commands.md#从请求或-node-宿主管理链接) 和 [`setup`](../install/commands.md#选择路径配置)，都不接受 `in`。

## 准备源码依赖

[单独使用源码](../../docs/development/setup.md#单独消费源码入口)时，`deps`、`show`、`inspect` 用 `manager` 的生产依赖。
导入时 `declarations` 就要能解析 `cli`，`cli` 也要能解析 `contracts`。并排链接源码包时，可在共同上级提供这两项。

独立脚本由 Node 直接运行，使用脚本自己的依赖。分派结构化命令或 YAML 请求才需要 `local`。
安装依赖、运行作者命令、管理设置还要分别提供 `install`、`build`、`settings`。完整的 `launcher` 选择这四项。

手动链接时，`manager` 须能解析所选的包；管理设置时，`declarations` 也须能解析 `@just-run/settings/schema`。

## 从源码调用依赖命令

假设[使用方](../../docs/projects/create.md#本地项目)把笔记工具绑定为 `book`。在该目录运行：

```sh
global-jr exec --in . --from book -- notes count "  Notes  "
```

命令树将 `--from` 解析为必填字段 `from`，把根命令名之后的字符串原样放进 `args`。对应的源码动作 `exec` 输入为：

```json
{"in":".","from":"book","command":"notes","args":["count","  Notes  "]}
```

没有后续参数时也传 `args: []`。临时选版另传 `version`，同时显式传 `in`，详见[临时试用](../install/releases.md#临时试用)。

这个结构化命令返回 `{"stdout":"5\n","stderr":"","exitCode":0}`。调用 `exec` 动作时检查 `exitCode`，不能把返回对象本身当作成功。独立脚本直接继承标准流，不把输出再收集到返回值里。

默认根树另用 `invoke` 接收尚未匹配子命令的参数，按当前命令环境分派。执行 YAML 请求则用 `run`，见[调用本地动作](../../docs/execution/overview.md)。
