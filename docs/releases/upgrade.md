# 迁移已有配置和调用方

按已有脚本、配置或发行锁选择要核对的项目。修改前保留原件，先在副本中用同一输入比较实际选中的入口和结果。

- 在终端使用 JR：[迁移旧脚本](#迁移旧脚本)，再核对[输出字段](#更新结果读取方)。
- 维护清单或请求：[复核宿主版本要求](#复核宿主版本要求)，再[按用途迁移字段](#按用途迁移-project)。服务运行中的旧任务还要核对[恢复条件](../../plugins/service/docs/operations/recovery.md#迁移服务清单路径)。
- 在程序中调用：[更新源码导入和参数](#更新源码导入和参数)。
- 已有发行依赖：[沿用旧版发行锁](#沿用旧版发行锁)。

## 复核宿主版本要求

旧版曾用固定值 `0.1.0` 比较 [`runtime`](../composition/manifest.md#核对-jr-宿主版本)。升级后，`runtime: 0.1.0` 只接受实际版本为 `0.1.0` 的 JR。先确认作者为何指定这一版，再决定是否修改。

1. 用目标版的 [`global-jr check`](../../plugins/launcher/README.md#检查运行环境) 核对 `jr`，再[按项目查要求](../../plugins/manager/docs/query.md#按项目核对宿主要求)，找到声明 `runtime` 的清单。
2. 确实依赖旧版时，保留声明并使用匹配的 JR。若只是为绕过旧版误判，在源码副本中改为目标版本或移除不必要的要求，用目标版复跑受影响的入口。
3. 要更改已发行插件的要求，由作者发布新版本，使用方再[更新对应依赖](../../plugins/install/docs/releases.md#持久切换)，不要手改 `jr.lock`。

## 沿用旧版发行锁

旧 `jr.lock` 可以直接[按锁恢复](../../plugins/install/docs/releases.md#按锁恢复)，复用已有缓存。恢复全部发行依赖前，核对整棵依赖树的[宿主版本要求](#复核宿主版本要求)；一个入口能运行，只能说明它选中的路径兼容。锁里没有的字段不会从发行源自动补入。

要保留[发行清单的附加数据](../../plugins/build/docs/artifacts.md#哪些清单数据会交付)，先备份完整锁，升级构建、发布、安装和离线打包所用的 JR。

旧读取器会忽略锁中的 `manifestFields`。若旧工具重写锁后丢失数据，从备份恢复，或切换到用新工具发布的新版本。

## 迁移旧脚本

把旧的 `project` 和 `plugin` 子命令换成[按用途查询或直接执行](../../plugins/manager/docs/query.md)的命令。下表省略共同前缀 `global-jr`，用 `--in` 选目录、`--from` 选直接依赖。

| 旧写法 | 新写法 |
| --- | --- |
| `project list --project .`、`project info book --project .` | `deps --in .`、`deps book --in .` |
| `plugin list --project .`、`plugin info count --alias book --project .` | `show --in .`、`show count --from book --in .` |
| `project run --project . book notes count Hello` | `exec --in . --from book -- notes count Hello` |
| `project inspect ./jr.yaml` | `inspect ./jr.yaml` |

- 入口来源字段从 `project` 改为同层的 `provider`，分别核对[公开入口、声明和绑定](../../plugins/manager/docs/query.md#读取查询结果)。
- Node 宿主从 [`@just-run/runtime/actions`](../../plugins/runtime/README.md#按声明调用动作) 导入 `openActions`，用 `openActions({ in: "." })` 代替按目录打开的 `openProject`。
- 旧短命令仍用 `project run` 或固定到普通包的 `bin/jr.js` 时，先[核实归属并重建](../../plugins/install/docs/commands.md#重建旧链接)。后者可能误调当前项目的 `exec`，即使执行成功也要核对提供方。

## 按用途迁移 `project`

旧配置中的 `project` [按使用处解释](../records/decisions/261226-name-inputs-by-role.md)。下表中的输入仍接受旧键，读取时不改写原件。同一项即使值相同也不能并写新旧键。只改对应位置，保留示例和业务数据中的同名键。

| 旧键所在位置 | 新写法与含义 |
| --- | --- |
| [本地具名依赖](../../plugins/install/docs/releases.md#在本地项目中按名称声明依赖) | `marker: {release: stamp, version: ^1.2.0}`；`stamp` 是发行名，`marker` 是本地别名 |
| [服务动作绑定](../../plugins/service/docs/operations/management.md#在服务配置中选动作)、[接入目标](../../plugins/service/docs/operations/attachments.md#选择实现与换版)、[触发授权](../../plugins/service/docs/operations/events.md#用计数服务试跑余额提醒) | `manifest: ../app/jr.yaml` 指向相应清单，已有授权和进度按[服务恢复说明](../../plugins/service/docs/operations/recovery.md#迁移服务清单路径)核对 |
| [构建目标](../../plugins/build/artifact.ts)、应用打包、发布、版本联动和 [`buildLibrary`](../../plugins/build/docs/package.md#在-node-中调用构建插件) | `directory: ./plugin` 选源码目录。`buildLibrary` 要求绝对路径；发布时 `dir` 另指制品目录 |
| [构建插件的作者调用槽位](../../plugins/build/inputs.ts) | `invocation: {$input: {}}` 取得清单绝对路径 `file` 和命令参数数组 `args`；同步[调整槽位声明](../../plugins/build/docs/artifacts.md#迁移旧请求) |

旧[制品说明](../../plugins/build/descriptions.ts)中的 `project` 由[读取端](../../plugins/declarations/artifact.ts)逐处转为 `provider`。公开入口、原声明和绑定各自取值；同一处混用两个键会报错。

[随版管理动作](../../plugins/README.md#组合随版工具动作)路径中的 `project` 是安装目录名。启动器的跨进程传参、存量授权摘要和在途任务的冻结键也保留原协议。

## 更新结果读取方

兼容旧输入不代表输出保留双份字段。按实际消费的位置更新脚本：

| 读取位置 | 原字段或值 | 现在读取 |
| --- | --- | --- |
| [安装结果](../../plugins/install/docs/dependencies.md#核对安装结果) | `projects` | `manifests`，本机准备好的发行版清单路径数组 |
| [接入预览](../../plugins/service/docs/operations/attachments.md#预览并启用) | `preview.project` | `preview.manifest`，服务解析出的清单绝对路径 |
| [引用分析](../../plugins/declarations/README.md#引用查询的范围) | `kind: project` | `kind: manifest`，本地依赖清单引用 |
| [查询结果](../../plugins/manager/docs/query.md#读取查询结果) | 各层的 `project` | `provider`、`declaration.provider` 和存在绑定时的 `binding.provider`，分别配合同层 `version` |
| [命令上下文](../../plugins/cli/docs/inputs.md#读取调用上下文) | `cli.projectDir` | `cli.consumerDir`，可选的使用方目录；当前工作目录仍看 `cli.cwd` |

## 更新源码导入和参数

以下源码入口不保留旧别名。使用已交付的命令或 Node Runtime 时，另见[旧脚本对照](#迁移旧脚本)。

- **管理依赖**：`manageProject` 改用 [`manageDependencies`](../../plugins/install/install.ts)。第三个参数 `location` 可直接传使用方清单路径；使用选项对象时，把 `projectFile` 改为 `consumerManifest`。
  - 本地示例：`manageDependencies("install", {}, { consumerManifest: "./app/jr.yaml" })`。
  - **省略使用方清单意味着操作全局环境**。旧键 `projectFile` 和其他未识别的选项会在写入前被拒绝。
- **解析依赖**：`projectRef` 改用 [`dependencyRef`](../../plugins/sources/references.ts)，`selectProject` 改用 [`selectDependency`](../../plugins/sources/source.ts)。
- **读取设置**：原 `@just-run/settings-requests` 的取值和回调入口改从 `@just-run/settings` 导入。若只需合并普通值，选 [`@just-run/settings/layers`](../../plugins/settings/docs/development.md#从-node-调用)。
- **校验契约**：`@just-run/contracts/schema` 改用 `@just-run/schema`。原 `contracts/bindings` 中的函数按用途导入：
  - `asJson`、`digest`：`@just-run/contracts/json`。
  - `nested`：`@just-run/contracts/slots`。
  - `preflight`、`slotResults`：`@just-run/schema/preflight`。
