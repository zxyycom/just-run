# 托管动作使用 Settings 默认入口时，谁在执行取值动作？

2026-12-29 · JR `5faa2ea` · Linux x86_64 · Node.js 26.8.2。

**同一进程，两条调用路径**。在 `5faa2ea` 的对照中，普通槽位沿用宿主绑定；Settings 默认入口从受信全局项目选择本地动作，另建执行环境。两者命中不同实现，也不共用额度池。取消是否传到目标，还取决于调用方式。

[制品对照](261228-compare-hosted-plugin-artifacts.md)追查的是预览失败。本次只追踪已能执行的入口，区分导入模块、读取字段和真正执行动作。源码路径按 `5faa2ea` 复核，例如 `git show 5faa2ea:plugins/settings/index.ts`。

## 哪些插件会走这条路径？

核对 `plugins/extensions` 下 12 个顶层包的依赖声明和生产源码，排除测试、示例和基准。下表列出引用 Settings 主入口的 8 个包。
这些扩展中未发现业务代码直接创建 JR Runtime 或打开 Local 项目的调用。外部插件和用户配置的动作不在排查范围。

| 消费方 | 当时的触发条件 | 证据 |
| --- | --- | --- |
| Object Store | CLI 默认读配置；动作 `check` 仅读执行端环境和原件 | 动作实测 |
| System One | `check` 只检查材料；发送动作的 `via` 走回调槽位。CLI 可另选默认发送和刷新回调 | 实测检查与模型列表的刷新分支 |
| Magpie | 按需取网关或缓存路径 | 实测路径读取，未连接网关 |
| Audio Kit、Image Kit、Video Kit、Plot Kit | Python 入口按需读取解释器等字段 | 静态核对 |
| Pick Board | 读取解释器或连接端口 | 静态核对 |

在独立临时 `HOME` 和 `JR_HOME` 下，对 Object Store 和 System One 各放一份无法解析的全局设置文件。
两个相同的 5 字节内容引用得到 `{files: 2, distinct: 1, bytes: 5}`；一条文本问题也通过了离线检查。

两次检查的 Node 加载记录都有 Settings 主入口，没有 `plugins/settings/global.ts`。随后用 Magpie 的内联动作取路径，才观察到该模块、Execution 和 Local。

## 何时选定实现？

主入口按需导入 `plugins/settings/global.ts`。该模块通过 `plugins/local/requests.ts` 的 `openLocalActions` 读取所选 `JR_HOME/jr.yaml`，只接受本地动作。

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

`first` 缓存的是成功的值。`plugins/settings/callbacks.ts` 装配回调时核对授权、选出动作名，实际调用时才加载目标。二者都不是托管提交时的实现快照。

## 普通排队与重开宿主

用临时配置的 `init.plugins` 和 `plugins/service/host/host.ts` 的 `openHost` 启动进程内宿主。核对进程号，合成全局动作和宿主在同一 Node 进程内执行。

合成父动作同时读取 `quality: {$policy: 42}` 和输入槽位 `{$policy: 42}`。宿主的同名动作固定乘四，全局项目最初指向 A。

| 调用时序 | Settings 结果 | 宿主槽位结果 |
| --- | ---: | ---: |
| 切换前直接提交 | 84 | 168 |
| 先用另一任务占满额度，确认普通单为 `queued`，切到 B 再释放额度 | 126 | 168 |
| 恢复 A，提交 `held` 单，关闭宿主，切到 B，重开原状态并激活同一提交号 | 126 | 168 |

普通单在全局清单变化前后均处于排队状态。重开使用相同测试配置、同一进程中的新宿主，未模拟操作系统重启。
结果说明取值动作按实际执行时的全局清单选择，不能据此推断服务重新选择了原父动作。

## 额度和取消是否沿用宿主？

### 同名额度池

宿主和全局清单各设 `limits: {cpu: 1}`。同名目标均声明 `uses: {cpu: 1}`；父动作不占额度。
先用另一任务占满宿主额度。分别提交一次槽位调用、两次独立取值、两次已授权回调。用进入和释放事件观察目标实际并发数。

- 宿主使用量仍为 1，槽位目标要等宿主释放。其余四个目标在放行任何一个之前就已全部进入。
- 将相同全局目标交给**同一个** `localRuntime` 连调两次，第二次等第一次释放才进入。相同额度名不代表同一个池。

当时每次实际取值都经过 `executeBatch`，每次回调都创建并关闭 `localRuntime`。这里测的是调度额度，不是操作系统 CPU 利用率。
动作嵌套深度另由 `plugins/execution/depth.ts` 按进程内共享的调用链计数。

### 停止父单

合成目标在进入时报告事件，记录取消信号，等待测试放行后才退出。目标进入后对父单执行 `stop`。
三组父动作都收到取消，最终回执均为 `cancelled`。交换执行顺序复测，结果相同。

| 调用路径 | 目标收到取消 | 放行目标之前的父单状态 |
| --- | --- | --- |
| `ctx.get` 普通只读槽位 | 是 | `running` |
| Settings 内联取值请求 | 否，退出时仍未取消 | `running` |
| 授权回调，显式传入 `ctx.signal` | 是 | `cancelled` |

取值函数只接收请求和全局目录；回调还接收可选信号。本实验中，回调目标尚未退出就已拿到取消回执。合成目标没有执行外部操作。

## 这些结果能说明什么？

当时已有[默认入口选择全局动作](../decisions/261226-resolve-settings-actions-at-default-entry.md)和[按消费方授权回调](../decisions/261225-authorize-default-callbacks-by-consumer.md)的约定。实验区分了独立的本地调用与[沿用宿主约束的子调用](../decisions/261218-select-execution-by-environment.md)，没有发现[已提交的宿主绑定](../decisions/261216-freeze-hosted-bindings-per-submission.md)被替换。

本次没有重新制包、访问外部服务或验证 Windows。后续如何选择执行端见[装配决策](../decisions/261229-compose-settings-with-an-executor.md)，显式使用宿主槽位的结果见[独立制品复验](261229-verify-hosted-settings.md)。
