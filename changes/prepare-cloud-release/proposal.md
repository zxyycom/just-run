# Proposal

准备 JR 云端发行的实施计划。

## Why

本机试装和云端正式发布需要不同权限，发布时重建会使验收失效。

## Outcome

可本地准备 0.3.0 候选，在仓库工作流中预演并从标签发布同批原件。

## Scope

### Intended Change

JR 自构建请求生成独立入口、完整 ZIP、单包和摘要，工作流分开验收和发布。

### Resulting Impacts

同步源码定版和变更说明，核对锁定子模块与受管升级，旧安装单独说明。

## Success Criteria

核对工作流触发及权限，隔离执行本地发行、试装、错误标签拒绝和摘要核验；注明未实际运行的远端与平台检查。

## Affected Owners

根清单、requests、scripts、.github/workflows、开发与版本说明。
