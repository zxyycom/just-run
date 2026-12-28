# Design

自检和执行共用实际 JR 宿主的版本，只在选定执行路径后比较其精确要求。

## Context

[两版单文件和混合锁对照](../../docs/records/investigations/261227-trace-runtime-and-attachment-failures.md#谁提供运行中的-jr-版本)暴露了两个独立错误：固定版本不随构建变化；读锁时逐项比较又会让未选依赖阻断调用。

## Goals / Non-Goals

按[实际宿主决策](../../docs/records/decisions/261228-check-runtime-against-active-host.md)核对精确要求，不改变版本选择、共享服务的启动来源或业务入口签名。

## Decisions

### Intended Change

- [Launcher](../../plugins/launcher/source.ts)从源码或普通安装包的宿主清单取版本；[单文件](../../plugins/launcher/start.ts)读根发布方，不取挂载插件、业务项目或相邻 `build.json` 的版本。[自检](../../plugins/launcher/README.md#检查运行环境)在原有 Node 字段外报告 `jr`。
- [Sources](../../plugins/sources/release.ts)按异步调用隔离宿主版本。读清单和锁时校验要求格式，保留身份与来源检查。[查询](../../plugins/manager/docs/query.md#读取查询结果)展示各项目自己的 `runtime`，不汇总整条挂载路径的兼容性。
- 执行前检查使用方、选中的挂载或转导路径和提供方。冲突时在对应模块加载前指出来源、要求和实际版本。复用绑定不能跳过本次检查。[安装](../../plugins/install/install.ts)交付的是选中发行件的整棵依赖树，检查范围相应扩大。

### Resulting Impacts

版本未知时，自检失败；仍可查询，选中路径有要求才拒绝执行。[直接用 Node 调用](../../plugins/runtime/README.md#按声明调用动作)不从库版本推断宿主。
[旧声明迁移](../../docs/releases/upgrade.md#复核宿主版本要求)保留 `0.1.0` 的精确含义，不自动改锁。

## Risks / Trade-offs

客户端和服务可能不是同一版。具名服务仍由全局安装启动；显式配置启动的源码或普通包独立 worker 可继承启动方版本。单文件的 worker 不经过命令入口，须自行读取根发布方；缺少根描述时也不能借用父进程版本。

## Open Questions

本次无未决项。项目自动选版和全局回退另见[宿主讨论](../../docs/records/issue-drafts/261227-identify-jr-host.md)。

## Implementation Observations

2026-12-28，Linux x86_64、Node 26.8.2、Bun 1.4.4，临时 `HOME` 和 `JR_HOME`。以下结果仅对应当时的工作区与制品，未替换真实安装或服务。

- [双制品回归](../../tests/distribution/runtime-version.integration.ts)：同一源码构建 0.3.0 和 0.9.7，只复制单文件，移走发行源。同锁下两版都能查到两项要求，各自只执行匹配或无要求的目标，冲突模块未初始化。未选项改为范围后，读锁仍失败。
- 删除副本的描述区，即使相邻 `build.json` 和业务项目的版本均匹配，自检和有要求的调用仍报告身份未知。查询及无要求的调用成功。
- [项目命令](../../tests/projects/dependency-command.test.ts)、[绑定复用](../../tests/projects/targeted-loading.test.ts)、[无宿主调用](../../tests/projects/runtime-boundary.test.ts)和[托管发行绑定](../../tests/hosting/project-host.test.ts)共 39 项通过，包含只读帮助和跨宿主复用绑定；[发行集成](../../tests/distribution/release.integration.ts)和[两轮自构建](../../tests/distribution/build.integration.ts)通过。
- 0.4.0-local.1 安装版客户端访问临时回环服务。安装包 worker 和 0.9.7 单文件 worker 均接受匹配自身版本的 `preview-attach`，拒绝 0.1.0，关闭后子进程正常退出。
- 默认门禁触及进程组保护线后停止。[低内存门禁](../../docs/testing/strategy.md#选择检查) `bun run gate --low-memory` 两轮各 12 项通过，采样峰值分别为 956、958 MiB。仍检查源码对声明的使用，但跳过声明文件内部检查；采样值不是内存上限。
