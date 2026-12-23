# 调度内核：一次批量微调的成本

直接在 scheduler-core `83bd051` 上对照，Linux x64，Node 26.8.2。只测内核，不含 JR 的授权、调用复用、回执、磁盘保存或网络。下面是确定性计数，不是计时、生产负载分布或已取得的加速。

复核时在 `vendor/scheduler-core` 下用 `node --input-type=module`，从 [state.ts](../../../vendor/scheduler-core/src/state.ts) 导入 `State`。每个样本新建状态，用一次 `edit({add})` 按列出的顺序登记全部任务，不设资源限制。下面只计登记后的操作。

## 每项只多等一个任务

**先让队序本来就合法，隔离关系表示的成本。** 固定 128 项：`p0…p63, main, t0…t62`。选前 K 个 t，每个最初观察前 D 个 p；其余项没有关系。现在让选中项各多观察 main，保留旧关系。

按[现有契约](../../../vendor/scheduler-core/docs/resources/state.md#编辑任务图)，省略字段表示保留，传数组表示整列替换。以下 `selected` 是选中的 ID 数组，`s` 是登记后的状态：

```js
const before = s.snapshot();
const update = selected.map(id => ({ id, observes: [...s.get(id).task.observes, 'main'] }));
const { delta } = s.edit({ update });
const count = rows => rows.reduce((n, row) => n + row.observes.length, 0);
console.log(count(update), count(delta.change.update), Buffer.byteLength(JSON.stringify(delta)));
const restored = State.restore(before, [JSON.parse(JSON.stringify(delta))]);
```

| K | D | 新增关系 | 输入和增量各含的观察引用数 | 整份增量 JSON 字节 |
| ---: | ---: | ---: | ---: | ---: |
| 8 | 0 | 8 | 8 | 534 |
| 8 | 8 | 8 | 72 | 854 |
| 8 | 64 | 8 | 520 | 3,526 |
| 32 | 0 | 32 | 32 | 1,324 |
| 32 | 8 | 32 | 288 | 2,604 |
| 32 | 64 | 32 | 2,080 | 13,292 |

每组都核对了点查、按 main 和 p0 反查、队序、从旧快照加增量恢复；重送同一完整补丁返回空增量。字节数依赖样本命名。引用数是 K × (D + 1)，不是内核新建了这么多条边。[字段比较和验环](../../../vendor/scheduler-core/src/model.ts)、反向成员差异和 [Ready.refresh](../../../vendor/scheduler-core/src/ready.ts) 仍会读取已有关系。

**下一项对照**：在相同最终图和一次提交边界下，比较传整列、只传差异、先积攒差异再按需处理。分开量输入展开、旧关系扫描、增量、反查和恢复；若只减小请求但仍重建整列，应据实报告。对重复引用须保持计数，不能直接按集合去重。

## 一次改边会动多少排队位置

按 `t0…t(N-2)` 排列，分别把 main 插在 t0 前、紧随 t0、队尾。只提交一次 `edit({update: [{id: 't0', observes: ['main']}]})`。对照编辑前后 `admissionQueue().entries` 的 ID；只在编辑期间用 `node:test` 的 `mock.method(Ready.prototype, 'reorder')` 记录实参长度，随后恢复原方法。核对反查和快照加增量恢复的队序。

| main 的位置 | 实际换位的位置数 | 交给 reorder 的位置数 |
| --- | ---: | ---: |
| t0 前 | 0 | 0 |
| 紧随 t0 | 2 | N |
| 队尾 | N | N |

N 取 32、128、512、2,048 时均成立。新增前置原本在后方时，`State.#planOrder` 调用[拓扑排序](../../../vendor/scheduler-core/src/order.ts)，`Ready.reorder` 重建全队位置。**最值得区分的是相邻和跨全队两种情况**：前者可以试验局部修复，后者确实有 N 个位置改变。不能凭这一项计数推断总复杂度或收益。

## 为什么不能自动合并独立操作

初始顺序 `t0, t1, main`，给 t0、t1 各加一条观察 main 的关系。中间没有查询和派发。每组最后检查反查、快照恢复，再反复 `admit()` 并立即成功 `settle`，得到：

| 操作 | 修订增加 | 恢复后取票顺序 |
| --- | ---: | --- |
| 一次 edit 同时改两项 | 1 | main → t0 → t1 |
| 先改 t0，再改 t1 | 2 | main → t1 → t0 |
| 先改 t1，再改 t0 | 2 | main → t0 → t1 |

[同一合法队序](../../../vendor/scheduler-core/docs/decisions/261222-order-admission-by-topology.md)也是后一次编辑的输入。先改 t0 后，队序已是 `t1, main, t0`；再排时 t1 比 t0 靠前。即使不看修订号，只看派发，也能区分前两种操作。

放大到 N = 512、main 在队尾、前 32 项各加一条观察：一次 edit 触发 1 次全队重排，倒序分 32 次编辑触发 32 次；两者均刷新 32 个目标。这个差异说明一次操作不宜拆成循环，**不是**把 32 次已受理请求改为一次的等价性能对照。

按需处理的试验应先限定在一次操作内部，或只延迟可重建的派生信息。沿用[开关与点查反例](baseline.md#批量操作与延迟兑现)，在连续写之间逐一插入点查、反查、预演、准入和保存，核对每次结果与恢复。再比较命中与合并次数、未命中查找、首次读取补做的工作、保留空间和清理成本。已有[双向索引](../../../vendor/scheduler-core/docs/decisions/261214-share-sparse-relation-index.md)是对照，不先增加第二套成员表。
