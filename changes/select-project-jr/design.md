# Design

只在确实需要选宿主的受管入口做启动前分派。不把选版和执行兼容校验混成一种声明。

## Context

[Launcher](../../plugins/launcher/start.ts)目前选择命令环境。[环境决策](../../docs/records/decisions/261217-select-command-environments-explicitly.md)区分最近项目和显式全局入口。
[宿主版本调查](../../docs/records/issue-drafts/261227-identify-jr-host.md)说明现有 runtime 是精确要求。

## Goals / Non-Goals

从本机受信安装选定 JR 后再加载项目。不得自动下载、执行项目给出的任意入口或把项目选版传给[共享服务](../../docs/records/decisions/261219-anchor-shared-host-at-global-installation.md)。

## Decisions

### Intended Change

暂定只读最少的声明与锁。优先核对最近项目的宿主锁（精确版本、来源、制品摘要），没有锁时按范围选择，无两者时用全局默认。
不复用插件选版参数表示宿主范围。锁缺件、摘要不符、要求冲突或无匹配版本时停止，给出恢复入口。

### Resulting Impacts

保留显式 global-jr。只读查询列出默认版、项目要求、实际版本、来源、入口和选择理由；不能执行项目代码或写锁。
在 A 放宽范围、切换默认版和增删插件后复查 A 的锁与实际进程版本。用坏锁验证在业务代码执行前停止。

## Risks / Trade-offs

[现有写锁路径](../../plugins/install/install.ts)会按插件集合重写文件。新增宿主字段可能在旧工具更新依赖时丢失。启动入口也必须避免重复分派。

## Open Questions

- 现有锁能否无损承载宿主选择，还是需要独立记录？如何让旧版继续处理插件锁？
- 多个受信来源提供相同版本时怎样消歧？哪些全局命令链接需要参与分派？对照真实命令后再定接口。
