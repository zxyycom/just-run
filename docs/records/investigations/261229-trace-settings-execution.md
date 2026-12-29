# 托管动作读取 Settings 时，谁在执行取值动作？

2026-12-29 · JR `5faa2ea` · Linux x86_64 · Node.js 26.8.2。

**同一进程，两条调用路径。** 普通槽位沿用宿主绑定；Settings 默认入口需要动作取值时，从受信全局项目选择本地动作，
在当前进程内另建执行环境。两者可以选中不同实现，也不共用额度池。回调和取值请求对取消信号的处理还不相同。

[制品对照](261228-compare-hosted-plugin-artifacts.md)解释了为什么尚未调用就可能在预览阶段失败。
这里追踪已能执行的入口，区分导入模块、读取字段和真正执行动作。

## 哪些插件会走这条路径？

核对 `plugins/extensions` 下 12 个顶层包的依赖声明和生产源码，排除测试、示例和基准。8 个包引用 Settings 主入口。
在这些扩展中，未发现业务代码直接创建 JR Runtime 或打开 Local 项目的调用。下表不包括外部插件和用户配置的动作。

| 消费方 | 源码路径与触发条件 | 本轮核对 |
| --- | --- | --- |
| [Object Store](../../../plugins/extensions/object-store/actions.ts) | CLI 默认读配置；动作 `check` 仅读执行端环境和原件 | 动作实测 |
| [System One](../../../plugins/extensions/system-one/commands.ts) | `check` 只检查材料；动作 `run` 的 `via` 走调用槽位。CLI 可另选默认发送和刷新回调 | 实测检查与模型列表的刷新分支 |
| [Magpie](../../../plugins/extensions/magpie/src/settings.ts) | 按需取网关或缓存路径 | 实测路径读取，未连接网关 |
| Audio Kit、Image Kit、Video Kit、Plot Kit | [Python 入口](../../../plugins/extensions/image-kit/python.mjs)按需读取解释器等字段 | 静态核对 |
| [Pick Board](../../../plugins/extensions/pick-board/actions.mjs) | 读取解释器或[连接端口](../../../plugins/extensions/pick-board/link.mjs) | 静态核对 |

在独立临时 `HOME` 和 `JR_HOME` 下，对 Object Store 和 System One 各放一份无法解析的全局设置文件。
传入两个相同的 5 字节内容引用，前者返回 `{files: 2, distinct: 1, bytes: 5}`；后者对一条文本问题完成离线检查。
Node 加载记录中有 Settings 主入口，没有 `settings/global.ts`。随后用 Magpie 的内联动作取路径，才观察到后者、Execution 和 Local。

## 何时选定实现？

[主入口](../../../plugins/settings/index.ts)按需导入[全局执行端](../../../plugins/settings/global.ts)。
它通过 [openLocalActions](../../../plugins/local/requests.ts) 读取所选 `JR_HOME/jr.yaml`，只接受本地动作。

对照 A、B 时只切换全局清单指向的模块路径，保留输入、设置表达式和动作名。
数值示例中 A 乘二，B 乘三；路径示例返回不同路径，刷新回调直接返回模块标记。

| 对照 | 结果 |
| --- | --- |
| Magpie 用固定路径，或只读另一个字段 | 全局取值动作调用 0 次 |
| Magpie 的 `gateway` 用内联动作。读两次，再由 A 换到 B | 前两次只执行 A 一次；原实例仍返回 A，新实例返回 B。工作目录有同名动作，未命中 |
| 文件请求取质量，输入 42；查看声明或显式给出质量 | 两种情况均未执行取值动作 |
| 同一 Settings 实例、同一请求，执行间切换 A → B | `first` 返回 84、84；`each` 返回 84、126 |
| System One 模型列表，仅改变 `refresh` 开关 | 关闭时不调用刷新动作，开启时调用一次合成目标 |
| 已授权的刷新回调在 B 时装配，切回 A 后首次调用 | 装配时未执行，调用时命中 A |

这里有两种不同的延迟行为。[first 缓存](../../../plugins/settings/docs/requests.md#何时重新取值)保留成功的值；
[回调装配](../../../plugins/settings/callbacks.ts)核对消费方授权、选出动作名，实际调用时才加载目标。二者都不能当作托管提交时的实现快照。

## 普通排队与重开宿主

用临时配置的 `init.plugins` 和 [openHost](../../../plugins/service/host/host.ts) 启动进程内宿主。
合成父动作同时读取 `quality: {$policy: 42}` 和已声明的输入槽位 `{$policy: 42}`。宿主的同名动作固定乘四。
全局项目最初指向 A。核对进程号，合成全局动作和宿主在同一 Node 进程内执行。

| 调用时序 | Settings 结果 | 宿主槽位结果 |
| --- | ---: | ---: |
| 切换前直接提交 | 84 | 168 |
| 先用另一任务占满额度，确认普通单为 `queued`，切到 B 再释放额度 | 126 | 168 |
| 恢复 A，提交 `held` 单，关闭宿主，切到 B，重开原状态并激活同一提交号 | 126 | 168 |

普通单在全局清单变化前后均处于排队状态。重开使用相同测试配置、同一进程中的新宿主，未模拟操作系统重启。
结果说明取值动作按实际执行时的全局清单选择，不能据此推断服务重新选择了原父动作。

## 额度和取消是否沿用宿主？

**额度。** 宿主和全局清单各设 `limits: {cpu: 1}`。同名目标均声明 `uses: {cpu: 1}`；父动作不占额度。
先用另一任务占满宿主额度。分别提交一次槽位调用、两次独立取值、两次已授权回调。用进入和释放事件观察目标实际并发数。

- 宿主使用量仍为 1，槽位目标要等宿主释放。其余四个目标在放行任何一个之前就已全部进入。
- 将相同全局目标交给**同一个** `localRuntime` 连调两次，第二次等第一次释放才进入。相同额度名不代表同一个池。

取值请求每次实际执行都经过 [executeBatch](../../../plugins/execution/index.ts)，回调每次调用都创建并关闭
[localRuntime](../../../plugins/execution/local.ts)。这里测的是调度额度，不是操作系统 CPU 利用率。
[动作嵌套深度](../../../plugins/execution/depth.ts)另用进程内共享的调用链计数。

**取消。** 合成目标在进入时报告事件，记录取消信号，等待测试放行后才退出。目标进入后对父单执行 `stop`。
三组父动作都收到取消，最终回执均为 `cancelled`。交换执行顺序复测，结果相同。

| 调用路径 | 目标收到取消 | 放行目标之前的父单状态 |
| --- | --- | --- |
| `ctx.get` 普通只读槽位 | 是 | `running` |
| Settings 内联取值请求 | 否，退出时仍未取消 | `running` |
| 授权回调，显式传入 `ctx.signal` | 是 | `cancelled` |

[取值函数](../../../plugins/settings/requests.ts)接收请求和全局目录；[回调](../../../plugins/settings/callbacks.ts)还接收可选信号。
已取消的回执在本实验中不代表回调目标已经退出。合成目标没有执行外部操作。

## 哪些是已有约定？

[默认入口选择全局动作](../decisions/261226-resolve-settings-actions-at-default-entry.md)和
[回调按消费方授权](../decisions/261225-authorize-default-callbacks-by-consumer.md)是明确取舍。
[嵌套调用沿用环境约束](../decisions/261218-select-execution-by-environment.md)和
[托管提交固定绑定](../decisions/261216-freeze-hosted-bindings-per-submission.md)也各有约定。

现有记录未明确：一个由受信设置选出的全局动作，在托管任务内究竟算宿主的子调用，还是一次独立的本地调用？
上述结果刻画当前行为，不替这个问题作决定。本轮没有重新制包、访问外部服务或验证 Windows。
