# 谁给普通函数加上命令或动作？

状态：已收束 · 更新：2026-12-26

## 起因

一个作者写了[笔记计数函数](../../../plugins/cli/examples/command-tree/text.mjs)，另一个作者想给它加命令，第三个人只想在请求里调用它。
后两人能否各做各的，不要求原作者先把函数登记成某种 JR 对象？

## 思路怎么变了

把 `ProjectDefinition` 换成一个列出 Node 模块、命令和动作的 `PluginDefinition`，仍然要求一个地方预先知道所有用法。
维护者指出，要看这些用法各自从哪里来：

- JS/TS 代码按模块规则导出函数，Node 调用方直接导入。JR 不参与这次调用。
- [独立命令](../../../plugins/cli/examples/command-tree/notes.mjs)使用 CLI 插件解析参数，用自己的 `invoke` 调用函数。命令名和参数由这段代码选择。
- [笔记清单](../../../plugins/cli/examples/command-tree/jr.yaml)用 `exports.actions.count` 把同一函数公开为 JR 动作。命令选择 `call: $count` 时才把这两件事接起来。

这些用法已有依据：[普通函数按需绑定为动作](../decisions/261217-bind-functions-as-actions.md)，[组合方选取输入，消费插件解释数据](../decisions/261225-locate-plugin-inputs-by-convention.md)。
JR 默认组合可以从同一份清单取值。这不要求函数认识清单，也不要求每种用法都经过同一个对象。

原设计（`ae662da:changes/rebuild-jr-from-independent-plugins/design.md`）把“项目”限定为共同维护一组约定的范围。
维护者期望用户无需区分 Project 和 Plugin，上轮却扩展了 `project run`。

在 `48ee8d1`，11 个其他插件目录中的 48 个非测试、非基准 TS 文件引用 `@just-run/project`。
[隔离对照](../investigations/261226-compose-actions-without-project.md)发现，无关命令的坏引用会在查询动作前阻断清单展开。换一段装配代码，原执行算法仍能校验输入和切换回调。

## 结论与去向

已采用[按使用入口组合](../decisions/261226-compose-capabilities-without-a-project-model.md)，以[目标依赖图](../../development/composition.md)约束实现。
由 Change `compose-jr-by-use` 承接。旧实现用于对照业务结果，不作为新实现的底座。下文保留当时的验收场景，命令拼写已跟随实现更新。

后续核对发现，取消统一模型后，发行名、构建目录和授权目标仍叫 `project`。名称相同容易让调用方以为可以互传。
Change `name-jr-inputs-by-purpose` [按使用处区分这些值](../decisions/261226-name-inputs-by-role.md)。旧单的身份和授权范围不因拼写变化而改变。
而 [Settings 的例子](261225-settings-requests.md)说明了一种相反的误解：入口各自独立，不意味着每种组合都要另发一个包。

### 先让两个调用方不依赖彼此

1. 在空目录中，用正式的 Node 入口从[笔记清单](../../../examples/command-tree/jr.yaml)查找和执行 `count`。不提供 Project、CLI、管理工具、服务或调度内核。不允许靠测试脚本预装全部实现。
2. 另一个作者只用 CLI 和普通函数做命令，不提供 JR 清单和执行器。然后把命令改接同一个动作：直接传空串给函数得到 `0`，走动作才被拒绝。改命令名不改动作。
3. 加入一个只读 README 的调用方。使未用命令的引用失效，动作点查和文档定位应继续，查该命令或完整检查应报错。破坏动作本身的引用，点查该动作也必须报错。

公共读取只管理数据、来源和引用展开机制。由需要某种结果的入口按约定取值，把命令树、绑定、设置等分别交给使用它们的代码。
保留[相关候选的冲突和判环检查](../decisions/261218-resolve-only-required-bindings.md)，以及语法、授权、锁和来源校验。不能通过捕获所有展开错误后静默跳过来满足第三项。

### 把用户操作和内部调用一起迁走

在[笔记工具示例](../../plugins/query.md#试一次命令和动作)中，编辑器私用 `book`，只公开改名后的 `peek`。命令按用户的问题划分：

| 想知道什么 | 命令示例 | 必须区分的结果 |
| --- | --- | --- |
| 我接入了什么？ | `global-jr deps --in .` | 直接依赖 `book` 的版本与来源 |
| 别人可以用什么？ | `global-jr show --in .` | 只有本层公开的 `peek`，不泄露私有绑定 |
| 依赖的计数动作怎么用？ | `global-jr show --in . --from book count --kind action` | 原动作的契约与示例，无需转导 |
| 怎样调用原命令？ | `global-jr exec --in . --from book -- notes count Hello` | 参数原样转交，得 `5`；命令内部仍按声明处绑定 |

同样处理清单查看、管理动作、嵌入 API、随版说明与脚本。迁移依据是使用任务，不是把 `project` 一律替换为 `plugin`。
保留[显式选环境](../decisions/261217-select-command-environments-explicitly.md)和[逐层公开](../decisions/261226-expose-only-declared-entries.md)，不为旧名称保留第二套实现。

### 用交付和旧状态否决不合格的替代方案

- 由外层选择构建、制包或离线交付，去掉 [Build 对 Delivery 的反向调用](../../../plugins/build/artifact.ts)。只构建普通命令不需要 Delivery；[离线交付](../../../plugins/delivery/bundle.ts)仍可使用编译和导入分析。
- 把源与版本选择留给安装和发行。保留[同一发行单元同版、使用方分别锁定](../decisions/261216-version-command-and-action-exports-together.md)，不要把发行身份变成普通函数的必填参数。
- 用同一工具验证源码和插件包都能改名挂载，独立命令移走源码仍可运行。JR 用同样的公开能力完成两轮自举。验证时物理移开旧 Project 包，不接受透传旧加载器的替代接口。
- 用隔离副本验证：切换版本后，新单使用新实现，[旧单保持原绑定](../decisions/261216-freeze-hosted-bindings-per-submission.md)。缺原件时拒绝替件，补回后按原号续查，不重复外发。

首个实施结果应当是前两个调用方分别可用并可重新组合。之后用三层依赖、按源安装和托管恢复检查它能否取代旧实现。
若换一个调用方仍须新增通用模型字段，或隔离时仍需旧 Project 包，就不能据此迁移默认 JR。
