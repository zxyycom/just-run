# 复用依赖管理和命令分派

在终端[查依赖或公开入口](../../docs/plugins/query.md)，直接用默认的 `global-jr`。要在请求中接入工具、按返回的别名查询，使用[随版管理动作](../../docs/installation/start.md#在请求中组合管理动作)。

## 选择入口

- **完整发行版**：按[安装目录中的绑定路径](../README.md#组合随版工具动作)引用管理动作。可调用 `deps`、`show`、`inspect`、五个依赖写动作以及 `link`、`unlink`、`setup`。随版动作清单不提供命令树或 `exec` 动作。
- **源码**：`plugins/manager/jr.yaml` 还声明命令树和分派动作。要挂载设置管理命令，单独选择 [settings.yaml](settings.yaml) 的 `settings`。它的 `--in` 只选设置声明，写入层由 `--scope` 指定。

查询本地或全局环境时，建议显式传 `in` 或 `global: true`。
用 `deps({in: ".", alias: "book"})` 查依赖，用 `show({in: ".", from: "book", name: "count", kind: "action"})` 查它公开的动作。

用 `source` 查发行源、用 `show` 的 `artifact` 查制品或用 `inspect` 的 `file` 读清单时，目标已经确定，不能再传 `in` 或 `global`。

[单独使用源码](../../docs/development/guide.md#单独消费源码入口)时，`deps`、`show`、`inspect` 用 `manager` 的生产依赖。
导入时 `declarations` 就要能解析 `cli`，`cli` 也要能解析 `contracts`。并排链接源码包时，可在共同上级提供这两项。

独立脚本由 Node 直接运行，使用脚本自己的依赖。分派结构化命令或 YAML 请求才需要 `local`。
安装依赖、运行作者命令、管理设置还要分别提供 `install`、`build`、`settings`。完整的 `launcher` 选择这四项。

手动链接时，`manager` 须能解析所选的包；管理设置时，`declarations` 也须能解析 `@just-run/settings/schema`。

`install`、`add`、`use`、`update`、`remove` 动作要求明确写入目标。不要用 CLI 的默认环境推断写入授权。输入字段和返回结果见[指定写入目标](../../docs/installation/start.md#指定写入目标)。

## 从源码调用依赖命令

假设[使用方](../../docs/projects/create.md#本地项目)把笔记工具绑定为 `book`。在该目录运行：

```sh
global-jr exec --in . --from book -- notes count "  Notes  "
```

命令树将 `--from` 解析为必填字段 `from`，把根命令名之后的字符串原样放进 `args`。对应的源码动作 `exec` 输入为：

```json
{"in":".","from":"book","command":"notes","args":["count","  Notes  "]}
```

没有后续参数时也传 `args: []`。临时选版另传 `version`，同时显式传 `in`，详见[临时试用](../../docs/installation/releases.md#临时试用)。

这个结构化命令返回 `{"stdout":"5\n","stderr":"","exitCode":0}`。调用 `exec` 动作时检查 `exitCode`，不能把返回对象本身当作成功。独立脚本直接继承标准流，不把输出再收集到返回值里。

默认根树另用 `invoke` 接收尚未匹配子命令的参数，按当前命令环境分派。执行 YAML 请求则用 `run`，见[调用本地动作](../../docs/execution/overview.md)。
