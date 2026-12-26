# 笔记动作能否离开 Project、CLI 和调度内核执行？

2026-12-26 · JR `48ee8d1` · Linux x64 · Node 26.8.2。以下是当时在临时副本中的对照。当前用法见[组合入口与依赖](../../architecture/dependencies.md)。

不经 Project，用一段针对本例的代码把清单接到现有执行器，能保留动作校验和回调。原版执行器仍会导入调度内核。
只在副本里分开一项校验后，普通动作可在没有内核、CLI 和 Runtime 包的目录中运行。

## 两个不同的阻碍

1. **CLI**。用 Node 的 `registerHooks` 拒绝解析 `@just-run/cli` 及其子路径。
   只声明 `exports.actions.count` 时，`readProjectDefinition` 仍能读出动作，但两个入口在选择动作前就失败：
   - 入口查询：当时的 `plugins/project/discovery.ts` 导入 `cli/mounts`。
   - 动作加载：当时的 `plugins/project/loader.ts` 导入 `cli/tree`。
2. **调度内核**。绕过上述入口，直接用[执行器](../../../plugins/execution/index.ts)的 `executeAction`。缺少内核时，导入失败指向 `scheduler-core/src/model.ts`。
   [执行逻辑](../../../plugins/execution/runtime.ts)只从[关系校验](../../../plugins/execution/scheduling/relations.ts)取 `rejectRelations`，同文件的查环逻辑才需要内核。

## 复核临时组合

用仓库外独占目录、独立 HOME 和 JR_HOME，以 `node --no-global-search-paths` 分进程运行。没有运行安装命令。

1. 只复制 Contracts、DSL 和 Execution 的包清单及源码，带上 ajv、yaml 及其生产依赖。确保包链接都在临时目录内，不提供根依赖、Project、CLI、Runtime 或 `vendor`。
2. 复制[笔记清单](../../../examples/command-tree/jr.yaml)和[原函数](../../../examples/command-tree/text.mjs)。用 DSL 的 `readDocument` 和 `expandManifest` 读出 `exports.actions`。
   用 `readBindingOptions` 和 `checkSchemas` 检查内联契约，得到四个动作，未导入业务函数。
3. 导入 Execution 确认上述失败。在副本把 `rejectRelations` 及其路径常量单独放到一个只导入 `Schedule` 类型的文件，改 `execution/runtime.ts` 的这一条导入。保留拒绝逻辑，不提供内核替身。
4. 用 Contracts 的 `moduleParts` 拆开每个本地模块地址，按清单位置导入具名函数，以 `{ default: fn }` 交给 `checkPlugin`。
   把它与第 2 步的绑定选项组装为 `registry`，调用 `executeAction({ registry }, name, input)`。
5. 另加 CLI、Inputs、Paths。用 `@just-run/cli/tree` 的 `runCommand` 定义 `size <text>`，回调转交同一个 `count`。不改业务模块。

| 对照 | 观察 |
| --- | --- |
| `count` 传入 `"  Notes  "` | 动作和新命令都返回 `5` |
| 传入空字符串 | 直接调用得到 `0`，动作在 `#/text` 拒绝，命令退出 1 |
| `transform` 换 `via` 回调 | 分别得到 `NOTES`、`(Notes)`；不存在的目标被拒绝 |
| 命令缺参、查看帮助 | 分别退出 2、0 |

## 只移除 CLI 导入就够了吗？

在另一空目录放同一份笔记清单和可读的 README，使用原仓的 [Declarations](../../../plugins/declarations/inspect.ts)。
每次从原始声明开始，分别调用 `documentation({files: [file]})` 和 `entry({file, name: "count", kind: "action"})`：

| 单独改动 | 文档定位与动作点查 |
| --- | --- |
| 无 | 分别得到 `available`、`count`，不要求目录中存在业务代码 |
| `exports.cli.notes.commands.title` 改成 `$/defs/missing` | 两项都在整份清单展开时报引用不存在 |
| `defaultAction` 改成 `missing` | 两项都报默认动作未公开 |

把第二行的输入只取 `defs` 与 `exports.actions` 交给原版 DSL，可读出 `count`。再把 `count` 自己的合并引用改成同一坏地址，动作展开也失败。
这能区分无关错误和所需输入的错误，不证明裁剪任意清单都安全。

## 限制

试验只处理同目录的具名函数和内联契约，执行前装入四项绑定。没有替代跨来源解析、按名查找、资源调度、构建、锁定、授权或旧单恢复。
临时目录已回收。新的正式实现仍需用自身公开入口复验，不能依赖这段试验接线。
