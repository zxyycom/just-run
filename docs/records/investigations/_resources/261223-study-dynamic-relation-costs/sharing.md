# 共享同一块关系，能否只改其中一处？

[主调查](../../261223-study-dynamic-relation-costs.md)的证据附录。沿用[上一轮的删除语义](../../261223-survey-dynamic-binary-relations.md)：只要还有一个来源支持，边就存在。**可以共享集合或子图，但不能把“本次与另一次声明内容相同”当成“只有一份声明”。** 对已知的公共集合，直接保存引用和各自的例外即可；若想自动找出更细的公共部分，还要看 ID 编码、判断顺序和修改方式。

## 同一右集只存一次，例外仍归来源

设每份声明 b 给出 `X_b × Y_b`。对给定的 x，只考虑仍生效且左端包含 x 的声明。把其中右端恰好等于 Y 的归在一起，记作 C；`H_b(x)` 是 b 在这一行排除的 y 的集合，限定在 Y 内。**C 非空时，这组声明给出的邻居是 Y 减掉孔集的交集**：

```text
⋃ (Y − H_b(x)) = Y − ⋂ H_b(x)     （两侧均取 b ∈ C）
```

比如 Y = {3, 11, 23}，A 排除 {3, 11}，B 排除 {11, 23}。只有 11 被两份同时排除；这一行还能看到 3、23。撤 A 后只剩 3。若本组没有来源，贡献为空；若另有不同右集的组，组间仍要求并、去重。

这给出三种不同的省法，均是本题推导：

- **存储**：K 份声明引用同一个有 q 个成员的不可变 Y，只存 q 个成员和 K 个引用，不为每份写 q 个成员。改某一行只记 `(b,x,y)` 例外，不能直接删共享 Y 中的 y。若列表每次重新送入，仍要读入并核对内容；用已有引用才能省掉这一步。
- **判这行有无邻居**：只要某一候选来源的有效孔数小于它的右集大小，就可以停。不要求各来源的右集相等。反向改用该来源在该列的有效孔数与左集大小。这里要求孔已去重、计数随修改维护；有额外过滤时，两侧都要按过滤后的集合算。也没省掉寻找候选来源的工作。
- **同一块的点查**：若 K 份生效声明连 X 都相同，在块内记录每一对被几份声明排除，记为 h，缺省 0。该组仍支持这一对当且仅当 `h < K`。撤回一份时 K 减一，还要按这份的孔清单减少对应的 h，不能只存 h。若 A 排除整条对角线、另一份全不排除，撤后者只改 K 就会让整条对角线消失；需要逐对通知时仍有这么多输出。

[Olteanu 的定义 3 与 Caching via Definitions](https://www.cs.ox.ac.uk/dan.olteanu/papers/o-beyondnp16.pdf#page=2)说明如何用引用复用同一个子表达式。[Green 等的定义 3.2、定理 4.3](https://www.cs.ucdavis.edu/~green/papers/pods07.pdf#page=4)说明正关系代数可以先保留贡献的符号，再赋值求结果。这里先在每份声明内部处理例外，再把仍支持一对的来源做布尔或；没有把带差集的查询直接套进正代数定理。这两篇也没有给上述动态更新开销作保证。

## 不知道哪些部分相同，怎样让它们自动共享？

把两个 ID 编成位串，一对是否在关系内就是一个布尔函数。约简有序二元决策图（ROBDD）按固定顺序逐位分支：两支相同就跳过这位；同一位、同一对孩子只保留一个节点。按 [Bryant 定理 1](https://www.cs.cmu.edu/~bryant/pubdir/ieeetc86.pdf#page=6)，固定位序后，同一函数约简得到的图除节点命名外是唯一的。多份声明使用同一张节点唯一表，就能让相同的剩余判断指向同一节点，哪怕各自还有别的分支。

**只改一对时，不必改动共享节点。** 保留每份声明自己的根引用。沿目标完整位串走；旧图跳过某位时，先让两支都指向当前旧节点。只递归改目标那支，另一支仍引用旧图；回程逐层约简，最后只替换这一份的根。其他输入在第一次走不同分支时就回到旧图。两端合计 w 位，至多做 w 次节点约简、建 w 个新节点。这是对上述算法的推导，不含更新其他索引、重算来源并集、回收旧节点或改位序。

### 同一块，换个位序

两端都是 0…255。分端顺序为 `x7…x0, y7…y0`，交错顺序为 `x7,y7,…,x0,y0`。取 S = {0, 17, 34, …, 255}，分别从两份 16 项的清单构造成员判断，做一次 AND 得到 `S × S`，再只排除 (17,17)。下表不计真假终点；“共用”是新旧两根可达节点集合的交集。

| 位序 | 原块可达 | AND 处理的不同节点对 | 建成原块时累计建节点 | 打孔后可达 | 与旧根共用 | 打孔新建 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 分端 | 90 | 47 | 233 | 97 | 85 | 11 |
| 交错 | 765 | 809 | 951 | 764 | 756 | 8 |

S 的判断是“高四位等于低四位”。分端时通过 x 的每条路都能接到同一个 y 判断。交错时，读完两端的高四位，要区分 256 种接下来所需的低位组合。打孔后两者都保留了多数旧节点。分端时 `97 − 85 = 12`，但只新建 11 个，因为还有一个节点在构造清单时已建好，不在原块的可达集合内。

### 同样每行去一对，分布和编码都重要

从全真根出发，按 x 递增逐点排除 256 对，每种情况都做 `256 × 16 = 4,096` 次节点约简。表内是“最终可达 / 全程累计新建”的非终点数。

| 每行排除哪个 y | 分端 | 交错 |
| --- | ---: | ---: |
| 都排除 0 | 8 / 510 | 8 / 757 |
| 排除 x | 765 / 2,558 | 24 / 1,020 |
| 排除 x 的 8 位倒序值 | 765 / 2,558 | 765 / 2,558 |

第二行交错时，一旦某对同位不同就能提前接受；分端时读完 x 还要区分 256 种“只排除一个 y”的行。第三行也可以看作**同一条逻辑对角线，只把右端 ID 用倒序位编码**。重新编号不改变业务关系，却能抵消交错带来的好处。

**能双向问，不等于两向代价相同。** 另取仅含 256 对 `(i,i)` 的关系。固定一端为 255，问另一端是否至少有一个值。遇到未固定的位先试 0，成功即停；按节点记忆结果，剩余位都自由时只看当前根是否非假。两向都只有一个邻居，分端时固定 x、固定 y 分别检查 8、765 个不同的非终点，交错时分别为 15、24。这里特意选了靠后才命中的值；这是这一搜索方法的反例，不是反向索引的下界。

## 最终布尔值没变，为什么还要算？

令 N 是不小于 2 的 2 的幂，`x = aN + b`、`y = 2c + s`，其中 a、b、c 各取 0…N−1，s 取 0 或 1。位序按 a、b、c、s，各段高位在前。A、B 都从全块开始：A 每行只排除 `2a`，B 每行只排除 `2b+1`。两份的孔一偶一奇，所以 A、B 的并集恒真，**结果没有非终点**。

每份图只有 `3N − 2` 个非终点：读 a 或 b 的满二叉树用 N−1 个，检查 c 时按还要匹配的后缀共享，用 N + N/2 + … + 2 个，最后判 s 用一个。但用通用 OR 合并时，读完 a、b 就有 N² 种不同的待合并节点对：一个还要排除指定偶数，另一个还要排除指定奇数。这里比较的是相对**已建好的图**的工作量；脚本构造每份图本身就输入了 N² 个孔。

再让 A 排除 (0,2)，得到 A′。B 仍支持这对，结果还是全真。下表“冷”是空的运算缓存，“热”保留上一次 OR 的全部结果；同一行始终共用节点唯一表。

| N | A、B 各自可达 | 初次 OR 冷：节点对 | A 改为 A′ 新建节点 | A′ 与 B 做 OR 热：新增节点对 | 同次 OR 改用冷缓存：节点对 |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 4 | 10 | 45 | 5 | 6 | 46 |
| 8 | 22 | 165 | 8 | 9 | 167 |
| 16 | 46 | 629 | 11 | 12 | 632 |
| 32 | 94 | 2,453 | 14 | 15 | 2,457 |

两张表的区别见 [Bryant 图 4](https://www.cs.cmu.edu/~bryant/pubdir/hmc-bdd18.pdf#page=9)：唯一表复用节点，运算缓存避免反复求同一对子图的结果。[Yoshinaka 等 §3.2](https://eprints.lib.hokudai.ac.jp/repo/huscap/all/50105/IPL112-16_636-640.pdf#page=8)给出了 AND、OR 输出为常量而 Apply 仍做二次量级工作的反例。这里借用末位分流的思路，另造了每行一个孔的输入，并非复跑论文数据。

已知只改 (0,2)，可以只查 B 对这一点的支持，不必重做整图 OR。**撤 B 时**，本例恰好只剩 A′，直接取它的根即可，(0,2) 这时才消失。若只保存最终真值，既不知道 A 的这次修改，也不能靠对全真图减 B 恢复 A′。更多来源时，要么按查询检查仍在的来源，要么维护它们的合并结果；两源例子没有证明任意撤回只换一个指针。

## 复核

Linux x86_64、Python 3.14.7，以下代码用 `python3 -B -` 从标准输入运行，不需安装。先穷举 3 个右成员、两份来源的孔和启停共 256 种组合；后续将每个待核对关系在完整有限域上逐点与显式集合比较。输出依次为每种位序的单块、三种打孔、双向判存在，再按 N 输出合并计数（A、B 节点数各占一列）。

这是自制小模型，没有用边标记取反、动态重排、垃圾回收或运算缓存淘汰。节点对按有序参数首次求值计，包括直接返回的情形；累计新建不扣不可达节点。没有把读取、排序、显式真值校验算进图运算计数。数字不是字节数、耗时或库与 JR 的性能保证。

```python
from functools import cache
from itertools import product

Y = set(range(3))
holes = [{y for y in Y if mask >> y & 1} for mask in range(8)]
for a, b in product(holes, repeat=2):
    for hs in ([], [a], [b], [a, b]):
        raw = set().union(*(Y-h for h in hs))
        missing = set.intersection(*hs) if hs else Y
        assert raw == Y - missing
        assert raw == {y for y in Y if sum(y in h for h in hs) < len(hs)}
        assert bool(raw) == any(len(h) < len(Y) for h in hs)

class D:
    def __init__(self, order):
        self.o = order
        self.T = [(len(order), v, v) for v in (0, 1)]
        self.U = {}

    def mk(self, i, a, b):
        if a == b:
            return a
        key = i, a, b
        if key not in self.U:
            self.U[key] = len(self.T)
            self.T.append(key)
        return self.U[key]

    def split(self, r, i):
        return self.T[r][1:] if self.T[r][0] == i else (r, r)

    def put(self, r, p, val, levels):
        levels = iter(levels)
        i = next(levels, None)
        if i is None:
            return val
        child = list(self.split(r, i))
        b = p >> self.o[i] & 1
        child[b] = self.put(child[b], p, val, levels)
        return self.mk(i, *child)

    def build(self, points, val, levels=None):
        r = 1 - val
        if levels is None:
            levels = range(len(self.o))
        for p in sorted(points):
            r = self.put(r, p, val, levels)
        return r

    def op(self, stop):  # 0: AND; 1: OR
        @cache
        def go(u, v):
            if u == v or u == stop or v == 1 - stop:
                return u
            if v == stop or u == 1 - stop:
                return v
            i = min(self.T[u][0], self.T[v][0])
            pairs = zip(self.split(u, i), self.split(v, i))
            return self.mk(i, *(go(*p) for p in pairs))
        return go

    def nodes(self, r):
        seen = set()
        def visit(u):
            if u > 1 and u not in seen:
                seen.add(u)
                for child in self.T[u][1:]:
                    visit(child)
        visit(r)
        return seen

    def has255(self, r, fixed):
        last = max(i for i, bit in enumerate(self.o) if bit in fixed)
        tests = 0
        @cache
        def seek(u):
            nonlocal tests
            i, lo, hi = self.T[u]
            if i > last:
                return u != 0
            tests += 1
            if self.o[i] in fixed:
                return seek(hi)  # 固定字节是 255，各位取 1
            return seek(lo) or seek(hi)
        assert seek(r)
        return tests

    def check(self, r, truth):
        for p in range(1 << len(self.o)):
            u = r
            while u > 1:
                i, a, b = self.T[u]
                u = b if p >> self.o[i] & 1 else a
            assert u == (p in truth), (r, p)

S = range(0, 256, 17)
block = {x * 256 + y for x in S for y in S}
all16 = set(range(65536))
for order in (range(15, -1, -1), [i for j in range(7, -1, -1) for i in (j+8, j)]):
    d = D(order)
    left = d.build({x << 8 for x in S}, 1, [i for i, j in enumerate(order) if j >= 8])
    right = d.build(S, 1, [i for i, j in enumerate(order) if j < 8])
    mul = d.op(0)
    r = mul(left, right)
    before = len(d.U)
    h = d.put(r, 0x1111, 0, range(16))
    d.check(r, block)
    d.check(h, block - {0x1111})
    print('block', len(d.nodes(r)), mul.cache_info().misses, before,
          len(d.nodes(h)), len(d.nodes(h) & d.nodes(r)), len(d.U)-before)
    for f in (lambda x: 0, lambda x: x, lambda x: int(f'{x:08b}'[::-1], 2)):
        d = D(order)
        holes = {x*256 + f(x) for x in range(256)}
        r = d.build(holes, 0)
        d.check(r, all16 - holes)
        print('holes', len(d.nodes(r)), len(d.U))

    d = D(order)
    diag = {x*257 for x in range(256)}
    r = d.build(diag, 1)
    d.check(r, diag)
    print('has', d.has255(r, range(8, 16)), d.has255(r, range(8)))

for k in (2, 3, 4, 5):
    n = 1 << k
    w = 3*k + 1
    d = D(range(w-1, -1, -1))
    domain = set(range(1 << w))
    ha = {x*2*n + 2*(x//n) for x in range(n*n)}
    hb = {x*2*n + 2*(x%n)+1 for x in range(n*n)}
    a, b = d.build(ha, 0), d.build(hb, 0)
    merge = d.op(1)
    u = merge(a, b)
    cold = merge.cache_info().misses
    before = len(d.U)
    a2 = d.put(a, 2, 0, range(w))
    fresh = len(d.U) - before
    u2 = merge(a2, b)
    retry = d.op(1)
    assert retry(a2, b) == u2 == u == 1
    d.check(a, domain-ha)
    d.check(b, domain-hb)
    d.check(u, (domain-ha) | (domain-hb))
    d.check(u2, (domain-ha-{2}) | (domain-hb))
    d.check(a2, domain-ha-{2})
    print('union', n, len(d.nodes(a)), len(d.nodes(b)), cold,
          fresh, merge.cache_info().misses - cold, retry.cache_info().misses)
```
