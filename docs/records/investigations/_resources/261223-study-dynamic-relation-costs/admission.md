# 一条例外怎样改变下一次准入的检查量

[动态关系成本调查](../../261223-study-dynamic-relation-costs.md)的复核材料。2026-12-23，Linux x86-64，JR `bd86162`、scheduler-core `83bd051`。第一项运行仓库里的内核；第二项只核对集合等式，未把它写进内核。

## 同一快照，不同的候选检查次数

A、B、C 三个额度池各有一份。先分别占满 A 和 B，让 n 个申请各要 A、B 一份。做一次空预演，让它们都因 A 不足而等待。把第 pos 项改为要 A、C。比较三种操作后归还 A：

- `skip`：不再查询。
- `list`：列出整条队列。这一步返回 n 行、共 2n − 1 条资源不足原因。
- `probe`：再预演一次准入，仍无票。

三条路径在归还 A 后的快照逐项相等。下一次预演都选中改过的那项，核销其票并归还 B 后，队首剩下的第一项都获配。每次只改一个位置，三种位置分开跑。

| n | 改动位置（从 1 起） | 归还 A 后，skip / list 各检查多少项 | 归还 A 后，probe 检查多少项 |
| ---: | ---: | ---: | ---: |
| 16 | 1 / 8 / 16 | 1 / 2 / 2 | 1 / 8 / 16 |
| 256 | 1 / 128 / 256 | 1 / 2 / 2 | 1 / 128 / 256 |
| 4,096 | 1 / 2,048 / 4,096 | 1 / 2 / 2 | 1 / 2,048 / 4,096 |

**计量边界**：这里的 [`admissionChecks`](../../../../../vendor/scheduler-core/src/state.ts) 只统计本例中实际探测了多少个候选，不计建图、资源字段数、堆调整、完整诊断、快照或时间。最初的空预演三路都检查 n 项。中间操作里只有 `probe` 多检查 1 项，这不代表 `list` 没有成本。以 n = pos = 4,096 为例，从首次空预演到选中改过的项一共检查 4,098 或 8,193 项，**不能**把末轮的 2 和 4,096 解释成总耗时相差 2,048 倍。派出这项后再立即尝试，两路在该例中都检查 0 项；不是每次访问都退化。

**源码解释**：[`Ready.retarget`](../../../../../vendor/scheduler-core/src/ready.ts) 先把改过的项从旧组移出。直接归还 A，余下成员仍共享 B 不足这个理由；检查组首就足以先跳过它们。中途若又试着准入，例外项再次因 A 不足而入组，`join` 对声明求交，B 不再共同。归还 A 后，`first` 不能因组首缺 B 就跳过例外项，须逐个拆出阻塞者，直到选中它。`admissionQueue()` 枚举诊断，不做这个归组动作。缓存影响工作量，未改变准入语义。

在 JR 根目录将以下代码传给 `node --input-type=module`（26.8.2）。输出列为 n、位置、分支、首次空预演、中间操作、归还 A 后首次选中、紧接着再试的检查数和获配 ID。使用 [State 公共接口](../../../../../vendor/scheduler-core/docs/resources/state.md)，不启动服务；[JR 派发](../../../../../plugins/execution/scheduling/scheduler.ts)也会预演后提交，但样本中的改额操作直接调用内核，不代表 JR 的真实请求分布。

```js
import { State } from './vendor/scheduler-core/src/state.ts';
import assert from 'node:assert/strict';
for (const n of [16, 256, 4096]) {
  const base = new State({limits: {A: 1, B: 1, C: 1}}, 'host');
  const runs = {};
  for (const pool of ['A','B']) {
    base.add({id: pool, uses: {[pool]: 1}});
    runs[pool] = base.admit().result.run;
  }
  const seed = base.snapshot();
  for (const pos of [1, n/2, n]) {
    let reference;
    for (const mid of ['skip', 'list', 'probe']) {
      const s = State.restore(seed);
      const changed = 't' + (pos - 1);
      s.edit({add: Array.from({length:n}, (_,i) => ({id: 't'+i, uses: {A:1, B:1}}))});
      assert.equal(s.admit({preview:true}), null);
      const cold = s.admissionChecks;
      s.edit({update: [{id:changed, uses:{A:1, C:1}}]});
      if (mid === 'list') {
        const rows = s.admissionQueue().entries;
        assert.equal(rows.length, n);
        assert.equal(rows.reduce((x,row) => x + row.reasons.length, 0), 2*n-1);
      }
      if (mid === 'probe') assert.equal(s.admit({preview:true}), null);
      const before = s.admissionChecks;
      s.settle(s.ticket('A', runs.A));
      if (mid === 'skip') reference = s.snapshot();
      else assert.deepEqual(s.snapshot(), reference);
      const next = s.admit({preview:true});
      const winner = s.apply(next).result;
      assert.equal(winner.id, changed);
      const after = s.admissionChecks;
      assert.equal(s.admit({preview:true}), null);
      console.log(n, pos, mid, cold, before-cold, after-before, s.admissionChecks-after, winner.id);
      s.settle(winner);
      s.settle(s.ticket('B', runs.B));
      assert.equal(s.admit().result.id, pos === 1 ? 't1' : 't0');
    }
  }
}
```

## 只看未满足条件和例外，能否安全跳过一组

固定一个来源，X 有 3 行、Y 有 4 个条件。每行的豁免集 H 和未满足条件集 U 各有 16 种选择，穷举 16⁴ = 65,536 个组合。以显式展开所有有效边为参照，逐个核对两种等价算法：对每个未满足的条件求豁免行的交集；逐行计算剩余阻塞数是否为零。

三者全部一致。其中 U 为空有 4,096 例；当未满足数严格超过任一行的豁免数上限时，9,453 例全部阻塞。其余 51,987 例不能仅由这个上限判定，17,314 例仍全部阻塞，34,673 例至少一行通过。若把严格大于误写为大于等于，单看两数相等且非零就会误跳过 5,475 个有可通过行的组合。这些是穷举计数，不是实际命中率。

在 Python 3.14.7 下用 `python3 -B -` 运行：

```python
from itertools import product
X, Y = set(range(3)), set(range(4))
subsets = [{j for j in Y if (m >> j) & 1} for m in range(16)]
counts = [0,0,0,0,0]
for H in product(subsets, repeat=3):
    E = {(x,y) for x in X for y in Y if y not in H[x]}
    holes = [{x for x in X if y in H[x]} for y in range(4)]
    h = max(map(len,H))
    for U in subsets:
        exact = X - {x for x,y in E if y in U}
        bycol = X.intersection(*(holes[y] for y in U))
        bysum = {x for x in X if len(U) - len(H[x] & U) == 0}
        assert exact == bycol == bysum
        if not U:
            counts[0] += 1
        elif len(U) > h:
            assert not exact
            counts[1] += 1
        elif not exact:
            counts[2] += 1
        else:
            counts[3] += 1
        if len(U)==h and h and exact:
            counts[4] += 1
print('cases/empty U/strict skip/inconclusive blocked/inconclusive passing/equality with pass:',sum(counts[:4]),*counts)
```
