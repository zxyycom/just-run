# 怎样看出测试区分了什么

[主报告](../../261223-separate-development-feedback-from-regression-tests.md)按时间回顾测试方法的变化。这里保留三组对照的输入和依据，分别说明搜索条件、规模和观察点如何改变结论。

## 账本搜索：标签真的参与了过滤吗？

9 月，skills 里有了一个[账本搜索用例](https://github.com/zxyycom/skills/blob/a627b2704dc7dbf516954b2a1992ea0ce9e2517e/tools/test-evidence/tests/public-boundary.test.ts#L207-L221)。后来的[账本条目](https://github.com/zxyycom/skills/blob/c28132a06c180af97afd8d161c53aab7eae824cc/docs/test-evidence/cases/test-evidence-query-show-001.md)说它检查带标签的搜索。[测试正文](https://github.com/zxyycom/skills/blob/c28132a06c180af97afd8d161c53aab7eae824cc/tools/test-evidence/tests/public-boundary.test.ts#L150-L171)用 `authoritative needle` 作搜索词，加上 `--tag beta`，要求结果里只有 `beta`。

这次复查沿用[同一组测试数据](https://github.com/zxyycom/skills/blob/c28132a06c180af97afd8d161c53aab7eae824cc/tools/test-evidence/tests/public-boundary-test-support.ts#L80-L91)，用随工具分发的命令行程序查询六次。下表用 `alpha`、`beta` 简写返回的记录 ID。只有 `beta` 带有 `beta` 标签。

| 搜索文本 | 只按文本搜索 | 再加 `--tag beta` |
| --- | --- | --- |
| `authoritative needle`（原用例） | `beta` | `beta` |
| `alpha remains queryable` | `alpha` | 无结果 |
| `Case` | `alpha`、`beta` | `beta` |

六次结果都符合“同时满足文本和标签”的要求。问题出在原用例的辨别能力：只有 `beta` 含有原搜索词，即使程序忽略标签，断言也会通过。

换成 `alpha remains queryable`，文本和标签分别命中两条不同记录，正确结果是空集。漏掉任一条件，就会多出一条记录。换成两条记录都有的 `Case`，又能直接看到标签排除了谁。

## 版本链：规模和限制各在验证什么？

11 月的[万版本单链测试](https://github.com/zxyycom/skills/blob/73f123dcb3738c68a372afa279c9505187f5f3da/tools/record-cli/tests/resource_records/regressions.rs#L114-L155)用一万个首尾相接的版本建索引，能暴露处理深链时的栈溢出。但随后的查询把深度设为 1、节点上限设为 2。从链的一端出发，只执行其中任一限制，都会得到两个节点。要判断两个限制是否分别生效，用三个节点、每次只放宽一个条件就能看出差异。大规模有助于暴露栈溢出，对分辨这两个限制却没有帮助。

这里对照的是历史测试正文。三节点方案是分析时提出的替代输入，未重跑历史门禁。

## 三镜头请求：默认值影响了哪些镜头？

这次在 JR `db4e855` 上用 `run` 执行[原请求](https://github.com/zxyycom/just-run/blob/db4e855a8999bab5c697f3f16f8ec012df57e725/examples/shots.yaml)，得到 5、5、10 秒。只把默认值从 5 改成 6，经标准输入传给同一命令，得到 6、6、10 秒。前两个镜头继承默认值，第三个有自己的时长。

这个对照只能说明哪些镜头继承了默认值。要分辨恢复时复用结果还是再次上传，还要核对恢复前后的实际调用次数。
