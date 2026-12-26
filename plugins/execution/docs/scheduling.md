# 安排同批任务与资源

在[请求顶层](../../dsl/docs/requests.md#调度)用 `schedule` 约束本批。要等其他任务完成，先看[同批前置关系](#同批前置关系)；要把一次调用计入多个池，见[组合资源](#组合资源)。

## 限制本批用量

1. 执行环境定义共享池。本地在 `jr.yaml` 或[本地配置](../../local/README.md#直接绑定模块)中写 `limits`，托管时由服务[首次启动](../../service/docs/requests/batches.md#本机示例)的 `init.limits` 建立。
2. 动作用 [`uses`](../../actions/docs/contracts.md#动作字段) 按池名声明初始用量，份额为正安全整数。
3. 要给一批任务另设上限，在请求的 `schedule.limits` 中按共享池名填写非负安全整数。请求不能增加共享容量。

例如，[计数请求](../../../examples/batch.yaml)配合[共享额度配置](../../../examples/managed.yaml)使用。每项占 1 份 CPU，共享上限为 2，下面的设置使本批一次最多执行一项：

```yaml
schedule: {limits: {cpu: 1}}
```

按[本地示例](../../../examples/README.md#在当前进程调度)试跑，先核对计数结果，再把本批上限降为 0，预览会拒绝这份请求。

### 预览通过后为什么还要等

**容量与余量不同**。换算后的初始需求超过共享或批内任一上限就失败；未超限但余量不足才等归还。容量为零时不能新增正用量。临时停发用[暂停分配](../../service/docs/operations/limits.md#调额与暂停分配)。

预检会拒绝无查重键的根动作的超限需求。带键动作可能[复用已有调用](../../actions/docs/binding.md#调用位置与查重键)，嵌套动作也可能不执行；实际新申请时仍要检查容量。预览通过不代表已获配。

同一执行环境中，初次派发和[运行中排队](context.md#排队与撤销)共用队列。新申请默认排尾；队首受阻时，后面的申请可以先获配。托管时，管理员可[改序或让旧项等待新批结算](../../service/docs/operations/queue.md)。

## 同批前置关系

托管请求用 `schedule.relations`。**键写谁要等，数组写等谁**。例如 `first: {dependsOn: [prepare]}` 表示 `first` 等 `prepare` 成功。

| 等待条件 | 前置项满足什么条件 | 前置项失败或确认取消时 |
| --- | --- | --- |
| `dependsOn` | 全部成功 | 立即阻断等待方，无需等其余项结束 |
| `observes` | 全部确认结束 | 该项算作已结束，继续等其余项 |

两个字段都可选，也可同时使用。服务接管时把前置项排在等待方之前。等待方已有[队列位置](../../service/docs/operations/queue.md#调整申请顺序)，但要等全部条件满足后才会计算查重键、申请额度。关系只控制派发时机；要按需取只读动作的结果，见[嵌套调用](../../actions/docs/binding.md#嵌套调用与复用)。

- 双方都用同批展开后的顶层项名（[`tasks` 的 `id`](../../dsl/docs/requests.md#逐项指定动作) 或 [`variants` 的键](../../dsl/docs/requests.md#同一动作的多组输入)），可以引用写在后面的项。组合动作整体算一项，内部请求不能声明 `schedule.relations`。
- 预览和服务接管都校验项名和关系。每个等待方的两个数组合起来，任一前置项最多出现一次。项名必须存在，不能引用自身，两类关系合起来也不能成环。

### 离线预览计数示例

将下面的请求保存为工作目录下的 `relations.yaml`。每一步都用 `count` 统计各自输入的长度，`cleanup` 只模拟清理。

```yaml
schedule:
  relations:
    first: {dependsOn: [prepare]}
    second: {dependsOn: [prepare]}
    cleanup: {dependsOn: [prepare], observes: [first, second]}
    next: {dependsOn: [first, second, cleanup]}
tasks:
  - {id: prepare, run: {$count: go}}
  - {id: first, run: {$count: hello}}
  - {id: second, run: {$count: 'world!'}}
  - {id: cleanup, run: {$count: end}}
  - {id: next, run: {$count: next}}
```

从本版 README 所在目录复制 [`examples/managed.yaml`](../../../examples/managed.yaml) 和 [`examples/plugins/count.mjs`](../../../examples/plugins/count.mjs) 到工作目录，保留相对路径。已有同版文件可复用。预览会加载模块，确认来源后在工作目录运行：

```sh
global-jr preview --config examples/managed.yaml relations.yaml
```

在预览数组中按 `id` 核对 `dependsOn` 和 `observes`，未设置的条件显示为 `[]`：

- `prepare` 的两个数组都为空。它成功后，`first` 和 `second` 可以并行。
- `cleanup` 要求 `prepare` 成功，并等 `first` 和 `second` 都结束。
- `next` 要求两项工作和清理都成功。若只写 `dependsOn: [cleanup]`，即使某项工作失败，清理成功后也能继续。

预览使用本地动作声明。执行这份计划时要[整批提交给服务](../../service/docs/requests/batches.md#一次提交有前置关系的任务)，本地 `run` 不执行带 `relations` 的请求。

## 组合资源

要让一次加法同时计入 CPU 和内存，沿用[加法示例](../../dsl/docs/requests.md#准备加法动作)的 `math.mjs`，在同目录新建 `pool.yaml`：

```yaml
limits: {cpu: 2, memory: 16}
plugins:
  sum: {module: "./math.mjs#add", uses: {cpu: 1}}
```

把请求保存为 `limited.yaml`：

```yaml
schedule:
  resources:
    calc: {cpu: 1, memory: 8}
  map: {cpu: calc}
  limits: {memory: 8}
run: {$sum: {a: 7, b: 2}}
variants: {original: {}, larger: {b: 5}}
```

在同目录预览两项，再运行，结果分别为 9 和 12：

```sh
global-jr preview --config pool.yaml limited.yaml
global-jr run --config pool.yaml limited.yaml
```

每项需要 1 份 CPU 和 8 份内存，本批最多同时执行一项。只把请求中的内存上限改成 7，预览就会报初始额度不足。

- `resources` 定义一份组合所需的各项份额。组合可嵌套，汇入同一池的份额累加。有同名共享池时还计入自身；没有时只是别名，如 `calc`，只能用于组合内部或映射目标。
- `map` 对动作提出的每个需求名只映射一次，组合内部的 `cpu` 仍指原池。`uses`、映射来源和批内上限都要用共享池名。
- 映射目标展开后必须保留原池；改成 `calc: {memory: 8}` 会因绕过 CPU 被拒绝。倍率必须是正安全整数；未知引用、循环、空别名或换算溢出也会报错。

同一调用按登记时的映射[调整占用](context.md#占用失败与接续)，按已记账的实际份额归还。另一个批次可选不同映射，仍竞争同一环境的共享池。[同键复用](../../actions/docs/binding.md#调用位置与查重键)已有调用不会按新批的映射再扣一次。
