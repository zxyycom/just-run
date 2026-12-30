# Proposal

本轮临时计划记录了 JR 如何精简主线回归测试，同时保留调用方依赖的错误检查。

## Why

多层重复搭建项目、启动命令，有时只验证了夹具自己的逻辑。相反，恢复结果即使正确，也可能多查了一次原单。取舍依据是删掉检查后，哪种错误会漏到谁手里。

## Outcome

九域保留了 127 个单文件复跑入口，`tests/` 净减 5,418 行。测试文件进程直接启动的子进程从 344 个减至 206 个。独立反例确认，误写、重复续查、发行来源混淆和吞掉失败仍能被检出。

## Scope

### Intended Change

从空集重审[九域](../../docs/testing/strategy.md#维护与复跑)常规测试及准备，先逐组审完 `projects`，再精简其余八域。撤掉无消费者的检查、重复矩阵和失用夹具，清理了 CLI 不再使用的原生包声明、开发链接及锁项。

### Resulting Impacts

核对了共享准备的其他使用者、仓外源码与制品消费、选测和单文件复跑路径，同步了测试与性能说明。主线开发清单、产品行为、内核及其指针、发布渠道和门禁规则均未改变。

## Success Criteria

- [九域取舍](design.md#intended-change)覆盖原 127 个文件，能定位保留的关键观察和退出的保护。
- [同口径实测](design.md#implementation-observations)确认代码、场景、实际启动与准备均减少；单文件、相邻检查和两种门禁通过。
- CLI 清单与锁一致，仓外调用和原生失败传播通过独立验证。关键反例命中目标断言，复跑说明与长期取舍已交接。

## Affected Owners

[调用方契约](../../docs/document-navigation.md#按改动找入口)定义预期，[主线测试](../../tests)验证行为，[门禁](../../scripts/gate.ts)负责选测与失败传播。[CLI 清单](../../plugins/cli/package.json)及[锁文件](../../plugins/cli/pnpm-lock.yaml)定义本包依赖。[测试策略](../../docs/testing/strategy.md)和[性能说明](../../docs/development/performance.md)分别指引复跑与测量。
