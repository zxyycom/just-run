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
