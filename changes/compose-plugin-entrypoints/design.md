# Design

同一个函数由独立程序直接调用，或由 JR 按绑定执行。

## Context

第一阶段验收见 `e1dba6a`。本阶段用[按入口验证](../../docs/records/decisions/261226-verify-independence-per-entry.md)的方法区分直接接线与 JR 调用。

## Goals / Non-Goals

复用公开入口和已有解析器，不靠猜测函数参数个数跳过执行器。整包安装升级和默认组合在下一阶段验收。

## Decisions

### Intended Change

独立程序将命令树、参数和调用函数交给 `@just-run/cli/tree`。JR 负责通过 Runtime 执行动作，包括需要上下文的模块。由调用方显式选择；不用新的清单开关。

### Resulting Impacts

- 从空目录按锁恢复生产依赖，再用独立制品验证只交付所需实现。区分源码目录的包导出、制品、帮助和错误用法。
- 对照公开与私有分片、两个文本回调；分别传入固定值、批次值和偏好值。给文档审阅和 CLI 传各自需要的数据，验证坏签名只影响 CLI。

## Risks / Trade-offs

只有输入输出相同不能证明消费独立。核对实际加载文件和依赖链接；复制到隔离目录，不沿用工作区安装或用户配置。

## Open Questions

无待决产品问题。先查现有交付方式，能直接复用时不增加入口。
