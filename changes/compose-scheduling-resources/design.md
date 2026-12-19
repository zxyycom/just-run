# Design

由内核提供单位资源向量的换算。JR 在请求边界读取定义与映射，按同一修订转换初次、立即和排队申请。

## Context

沿用第二轮算法样本和资源总草案。第 44 项及性能对照保留在[等待样本](resources/quota-wait.md)和[成本边界](resources/execution-cost.md)。

## Goals / Non-Goals

同一动作按调用范围映射资源，所有约束按同一组实际占用核对。跨语言重写、全局安装和生产数据迁移不在本次范围。

## Decisions

### Intended Change

按[设计依据](../../docs/records/decisions/261218-compose-resources-in-scheduler-core.md)落实：甲把 gpu 映射到 preview，经 render 同时占用 gpu 和 memory；乙直接用同一份 gpu。按[映射范围](resources/change-scope.md)验证独立修订。已登记的策略冻结，新申请可在新调用范围选择新映射，旧任务不隐式迁移。

### Resulting Impacts

保留原始共享约束、批内额度与嵌套授权。调用方只能增加约束；旧票据按已提交向量归还。按[复杂度优先的验收规则](../../docs/development.md#核对工作量与性能)验证原契约与失败路径。

## Risks / Trade-offs

路径汇合要累加真实消耗，不能只访问一次就忽略倍率。拒绝未知资源、环、溢出及绕过底层容量的改绑。

## Open Questions

无阻塞选择。策略性变化另行决策，极端负载优化由独立草案跟踪。

## 验收记录

[内核对照](../../vendor/scheduler-core/workflows/resources.ts)与 [JR 映射](../../workflows/resource-policy.ts)分别验证倍率、汇合、循环、溢出、特殊键和名称权限。动作仍须声明真实共享池名；组合别名只能用于映射目标或图内依赖。注册错误映射被拒后，旧绑定仍能执行。

实测 2,400 次合成输入与独立逐路径换算结果相符。52 层菱形图用汇合传播处理，不枚举 2⁵² 条路径。预检查按节点和边增长，首次换算受可达子图与输出排序影响；缓存空间仍随实际使用的不同根和单位向量长度增长。
