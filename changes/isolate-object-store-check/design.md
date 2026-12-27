# Design

按依赖分离离线入口，而不是在服务端猜测同一模块中哪段代码不会运行。

## Context

[制品对照](../../docs/records/investigations/261227-trace-runtime-and-attachment-failures.md#为什么只选-check-仍然无法托管)中，完整构建和只选 check 的 actions.mjs 逐字节相同。临时具名转导能通过，尚未证明完整按锁路径。
托管必须在执行前[冻结原绑定](../../docs/records/decisions/261216-freeze-hosted-bindings-per-submission.md)。

## Goals / Non-Goals

只拆确有不同依赖的入口。保留原来的发行单位、命令和远端动作，不要求每个动作各编译一份，也不以解决 #25 为前置条件。

## Decisions

### Intended Change

将 check 的运行实现放在独立模块，复用 checkBatch 和必要的输入处理。检查直接及间接导入，不能经共享模块再把 CLI、默认设置选择或远端加载器引回来。
从公开清单直接引用它，核对包内文件清单。不要只依赖打包器恰好裁剪某个转导。

### Resulting Impacts

按[入口独立性](../../docs/records/decisions/261226-verify-independence-per-entry.md)分开验证源码、完整发行件和按锁消费。旧版已发布制品不能覆盖；用新测试版本做隔离验证。保留旧任务与原绑定的对应关系。

## Risks / Trade-offs

入口可独立调用不等于交付文件可托管。单测 check 函数、只构建一个动作或直接绑定临时源码，均不足以验收。不要通过删掉发行资源来换取通过。

## Open Questions

无阻塞项。若仍有共享模块把非必要加载器带入核验，只继续拆到依赖可静态确定，不扩大为通用构建改造。
