---
title: "动态二元关系：整块增删、单点例外和双向查询能否兼得？"
id: "261223-survey-dynamic-binary-relations"
formedAt: "2026-12-23T07:13:46Z"
question: "给定两组任意离散 ID，哪些现成方法能直接接收它们的笛卡尔积、保留局部差异，并支持点查、双向枚举和按来源撤回？"
tags:
  - "dynamic-graph"
  - "graph-algorithms"
  - "indexing"
  - "performance"
  - "sqlite"
relations:
  - type: "补充"
    target: "261223-compare-constraint-matrix-updates"
    summary: "从固定关系上的条件变化，转向关系块本身的增删、重叠撤回与查询成本"
---

## 形成时背景

[上次实验](261223-compare-constraint-matrix-updates.md)固定了关系，只改变条件。这次改变关系本身：让一批申请同时等待一组条件，随后豁免其中一对，或者撤回整次声明。[托管准入](../decisions/261222-use-core-queue-for-hosted-admission.md)已有“只解除自己的等待”的要求；[任务控制讨论](../issue-drafts/261223-hosted-task-control.md)还没有选定新的关系表示。

## 调查目的

判断自研前能直接试用什么，以及批量写入省掉的工作是否会移到查询阶段。**若只关心当前有哪些边，GraphBLAS 已能用两份下标表一次赋值。若要单独撤回一份声明，普通关系库就能保留两份成员表和少数例外，不必先展开所有边。**

## 调查范围与依据

2026-12-23 核对一手论文、作者仓库说明和官方接口。下文把一个块限定为当次给出的有限集合 `X × Y`，两端都可不连续。分别检查写入、撤回、点查、给定一端列出另一端的**不同**邻居。只在本地运行预装的 SQLite 和 isl，未测 JR 或内核的执行时间、内存、持久化和恢复。

## 调查结果与边界

### 先用两份重叠的声明区分三种删除

令 `A = {2,7} × {3,11}`，`B = {7,42} × {11,23}`。每次声明有独立编号 b；单边也是块，两端各一个成员。将左、右成员分别存成 `L(x,b)`、`R(b,y)`；`H(b,x,y)` 表示只从 b 中排除这一对。只要仍有一份声明支持，边就存在。

| 操作 | 7 正查 | 11 反查 | 支持 (7,11) 的来源 |
| --- | --- | --- | --- |
| 写入 A、B | 3、11、23 | 2、7、42 | A、B |
| 只给 A 挖掉 (7,3)，记为状态 M | 11、23 | 2、7、42 | A、B |
| 从 M 撤 A | 11、23 | 7、42 | B |
| 另从 M 给 A 挖掉 (7,11) | 11、23 | 2、7、42 | B |
| 接上一步撤 B | 无 | 2 | 无 |
| 单独补一条 C = (7,11) | 11 | 2、7 | C |

**从有效边集减去 A、撤回 A、只给 A 打孔，结果不同。** 直接做集合差 `M − A` 会误删 B 仍支持的 (7,11)。只给 A 的 (7,11) 打孔时，两端看到的邻居暂时都不变，但撤 B 后就能看出区别。只存最终布尔值无法还原这些信息；只存覆盖次数也不能指明要撤哪一份。

### 现成关系库：写成员，不写乘积

Linux x64，在 JR 根目录以 `bun -` 运行 [bun:sqlite](https://bun.com/docs/runtime/sqlite)（Bun 1.4.4、SQLite 3.53.4，`:memory:`，`temp_store=MEMORY`）。上表逐步核对通过。以下 SQL 可复核状态 M；撤块时在一个事务内按 b 从三表删除。

```sql
CREATE TABLE L(x INTEGER, b TEXT, PRIMARY KEY(x,b)) WITHOUT ROWID;
CREATE TABLE R(b TEXT, y INTEGER, PRIMARY KEY(b,y)) WITHOUT ROWID;
CREATE TABLE H(b TEXT, x INTEGER, y INTEGER, PRIMARY KEY(b,x,y)) WITHOUT ROWID;
CREATE INDEX Lb ON L(b,x);
CREATE INDEX Ry ON R(y,b);
BEGIN;
INSERT INTO L VALUES (2,'A'),(7,'A'),(7,'B'),(42,'B');
INSERT INTO R VALUES ('A',3),('A',11),('B',11),('B',23);
INSERT INTO H VALUES ('A',7,3);
COMMIT;
CREATE VIEW W AS
SELECT L.x, R.y, L.b FROM L JOIN R USING (b)
WHERE NOT EXISTS (
  SELECT 1 FROM H WHERE H.b=L.b AND H.x=L.x AND H.y=R.y
);
SELECT DISTINCT y FROM W WHERE x=7;
SELECT DISTINCT x FROM W WHERE y=11;
SELECT EXISTS(SELECT 1 FROM W WHERE x=7 AND y=11);
```

一块有 p 个左成员、q 个右成员和 h 个例外，存 `p + q + h` 条记录而非 `p × q` 条边，另付索引维护成本。点查可在找到首个有效来源时停止；查不到时可能检遍该端的来源。正查若逐块取成员，需考察命中各块的右侧人数之和，再排除例外、去重；反查同理。本例的 [EXPLAIN QUERY PLAN](https://sqlite.org/eqp.html) 显示两向都用索引查成员和例外，都为 `DISTINCT` 建临时 B 树。

**相同输出，重复工作可以很不一样。** 再建 64 块，编号 i 从 0 开始，右端均为 0…127，左端只有一个成员：前 k 块为 7，其余为 100+i。无孔，两表合计始终 8,256 行。k 取 1、8、64 时，正查 7 都返回 128 个邻居；去掉 `DISTINCT` 实际分别返回 128、1,024、8,192 行。这是重复匹配数，不是耗时倍数。

### 论文怎样权衡更新与查询

Kara 等的 [Conjunctive Queries with Free Access Patterns under Updates](https://lmcs.episciences.org/15877/pdf#page=4) 正面研究给定部分参数、在增删之间反复查其余参数的问题。例 1.4 的动态集合判交对应这里的无孔点查：x 所在的块和 y 所在的块有没有交集？

**套到本题的推导：** 无孔时，正查是给定 x，列出满足 `存在 b：L(x,b) 且 R(b,y)` 的 y。反查交换两端，点查同时给定两端。三者中 b 都是两表共用但不输出的变量；x、y 各只出现在一表，两表合起来覆盖两端。按[定义 3.1](https://lmcs.episciences.org/15877/pdf#page=7)，这三种查询分别属于 CQAP₁。

**原文保证：** 令 N 为两表总行数。论文按连接键的出现频率[区分重、轻两部分](https://lmcs.episciences.org/15877/pdf#page=30)，对小块预先做更多连接，大块保留到查询时合并。[定理 5.2、推论 5.6](https://lmcs.episciences.org/15877/pdf#page=17)给出的折中是：选 `0 ≤ ε ≤ 1`，预处理 `O(N^(1+ε))`，每增删**一条成员记录**摊销 `O(N^ε)`，枚举延迟 `O(N^(1−ε))`。延迟包括首项、相邻两项和结束等待，不是整张名单的时间。

取 ε = 1/2 时后两项都是平方根量级。若在线矩阵向量乘法猜想成立，在两表独立且允许任意单条更新的模型下，不能把两者同时降到 `O(N^(1/2−δ))`（任意固定 δ > 0）。

这不是 SQLite 的执行保证，也不是单次整块更新的界。只允许整块写入撤回会限制更新序列；加入 `NOT EXISTS` 排除例外又改变了查询。不能把上述上下界直接套到这些情形。

### 其他实现各自解决哪一部分

- **直接给两份 ID 表。** [GraphBLAS C 2.0 §4.3.7.6](https://graphblas.org/docs/GraphBLAS_API_C_v2.0.0.pdf#page=193) 的标量赋值接收行、列下标数组，不要求连续。[python-graphblas 的 Extract 与 Assign](https://python-graphblas.readthedocs.io/en/stable/user_guide/operations.html#extract)支持读单元、行或列。一次写 `M[X,Y] = true` 与一次提交 `p × q` 个坐标不同，但接口不保证内部按两份集合存储或耗时只随 p+q 增长。布尔值覆盖也没有来源。
- **把关系当作布尔函数。** 用两组位编码离散 ID，块就是 `X(x) AND Y(y)`，并块用 OR，挖孔用 AND NOT。若 x 的位全在 y 前，单块只需把 X 判真的出口接到 Y 的根，能共享整个 Y，这是从图结构直接推得的。[Biodivine LibBDD](https://docs.rs/biodivine-lib-bdd/latest/biodivine_lib_bdd/) 可用 `eval_in` 点查，[select](https://docs.rs/biodivine-lib-bdd/latest/biodivine_lib_bdd/tutorial/p06_bdd_advanced_operations/index.html) 固定任一端再用 `sat_valuations` 枚举。要按来源撤回，须另存各块或把 b 也编码进去，查询时消去 b。[Bryant §3.2、§4.3](https://people.eecs.berkeley.edu/~russell/classes/cs289/f04/readings/Bryant:1986.pdf#page=7)说明位序能极大改变图大小，合并两图可能涉及两图节点数的乘积；单块紧凑不保证多次改动后仍紧凑。
- **从边流发现“整块加修正”。** [MoSSo §2.1、图 2](https://arxiv.org/pdf/2006.09935#page=2)（[作者实现](https://github.com/jihoonko/kdd20-mosso)）用组间全连加补边、删边无损恢复简单无向图。输入是单边增删，顶点分组互不相交且会调整。适合研究怎样从已有边找共同结构，不等于直接接受可重叠、可撤回的声明。
- **压缩已存在的邻接关系。** [动态 k²-tree §2.2、§3.2–3.4](https://arxiv.org/pdf/1707.02769#page=12) 支持点查、双向邻居和单边插删。[配套实验仓库](https://github.com/aplf/sdk2tree#implementations)区分静态 `k2tree` 和动态 `dk2tree`。基本树递归跳过全零子矩阵，范围查询按坐标区间找边；区间查询不是块写入，`{2,7} × {3,11}` 也不是从 2 到 7、从 3 到 11 的整个矩形。

### 整数坐标有规律时，压缩结果会变

[isl 的整数关系](https://libisl.sourceforge.io/tutorial.pdf#page=16)可以直接做并、差、限制定义域或值域。在 Linux x64 用 `python3 -B -`（3.14.7，ctypes，预装 isl-0.27-GMP）核对：用定义域限定 7 再取值域，反向限定 11 再取定义域，均得到上表 M 的结果；用交集判空确认 `M − A` 丢失 (7,11)。

另以 [isl_map_read_from_str](https://libisl.sourceforge.io/user.html) 读入 `{ [i] -> [j] : 条件 }`。连续区间 `0≤i<8192, 0≤j<128` 与等步长 `0≤i<24576, i mod 3=0, 0≤j<640, j mod 5=0` 各有 1,048,576 对，`isl_map_n_basic_map` 均为 1；用 `isl_map_subtract` 挖掉 (12,35) 后均为 4。改为两端各用前 k 个正整数的平方，分别显式写成 `(i=1 or i=4 or …) and (j=1 or j=4 or …)`，k 取 4、8、16、32，基本关系数为 16、64、256、1,024，`isl_map_coalesce` 后不变。这个计数只反映该版本和写法，不是耗时、字节数或所有编码的下界。

### 对 JR 的建议

先从真实声明统计有多少块天然给出两端、同一对最多由几份声明支持、单点例外有多少，并区分调用方只要判存在还是必须拿到完整名单。若大块常见且来源必须可撤，先拿成员表方案与[现有双向稀疏索引](../../../vendor/scheduler-core/docs/decisions/261214-share-sparse-relation-index.md)对照；若多为零散边，先保留逐边基线。本轮未证实有现成库能同时给任意重叠块、按源例外和三种查询提供上述性能保证，也没有据此改变调度契约。
