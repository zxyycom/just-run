# 安排同批任务与资源

在[请求顶层的 `schedule`](requests.md#调度) 里，`relations` 控制任务何时具备派发条件，`resources` 和 `map` 决定每次调用占哪些池。条件满足后仍要等额度。需要限制本批并发时，先看[批内上限和排队](requests.md#调度)。

## 同批前置关系

托管请求用 `schedule.relations`。**键写谁要等，数组写等谁**。例如 `first: {dependsOn: [prepare]}` 表示 `first` 等 `prepare` 成功。

| 等待条件 | 前置项满足什么条件 | 前置项失败或确认取消时 |
| --- | --- | --- |
| `dependsOn` | 全部成功 | 立即阻断等待方，无需等其余项结束 |
| `observes` | 全部确认结束 | 该项算作已结束，继续等其余项 |

两个字段都可选。等前置时，服务已为等待方登记[队列位置](../hosting/management.md#跨批调整派发顺序)，但不提前求键或占用额度。前置全部满足后才按队列顺序和可用额度调度。关系不传递结果或错误；要按需取只读动作的结果，见[嵌套调用](../plugins/binding.md#嵌套调用与复用)。

- 双方都用同批展开后的顶层项名（[`tasks` 的 `id`](requests.md#逐项指定动作) 或 [`variants` 的键](requests.md#同一动作的多组输入)），可以引用写在后面的项。组合动作整体算一项，内部请求不能声明 `schedule.relations`。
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

从本版 README 所在目录复制 [`examples/managed.yaml`](../../examples/managed.yaml) 和 [`examples/plugins/count.mjs`](../../examples/plugins/count.mjs) 到工作目录，保留相对路径。已有同版文件可复用。预览会加载模块，确认来源后在工作目录运行：

```sh
global-jr preview --config examples/managed.yaml relations.yaml
```

在预览数组中按 `id` 核对 `dependsOn` 和 `observes`，未设置的条件显示为 `[]`：

- `prepare` 的两个数组都为空。它成功后，`first` 和 `second` 可以并行。
- `cleanup` 要求 `prepare` 成功，并等 `first` 和 `second` 都结束。
- `next` 要求两项工作和清理都成功。若只写 `dependsOn: [cleanup]`，即使某项工作失败，清理成功后也能继续。

预览使用本地动作声明。执行这份计划时要[整批提交给服务](../hosting/batches.md#一次提交有前置关系的任务)，本地 `run` 不执行带 `relations` 的请求。

## 组合资源

要让一次加法同时计入 CPU 和内存，沿用[加法示例](requests.md#准备加法动作)的 `math.mjs`，在同目录新建 `pool.yaml`：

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
- `map` 对动作提出的每个需求名只映射一次，组合内部的 `cpu` 仍指原池。`uses`、映射来源和批内上限都要用共享池名。映射目标展开后必须保留原池；改成 `calc: {memory: 8}` 会因绕过 CPU 被拒绝。倍率必须是正安全整数；未知引用、循环、空别名或换算溢出也会报错。

同一调用按登记时的映射[调整占用](../plugins/usage.md#占用失败与接续)，按已记账的实际份额归还。另一个批次可选不同映射，仍竞争同一环境的共享池。[同键复用](../plugins/binding.md#嵌套调用与复用)已有调用不会按新批的映射再扣一次。
