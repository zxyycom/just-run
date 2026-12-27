# Proposal

本计划处理 [#20](https://github.com/zxyycom/just-run/issues/20)：让自检和兼容校验依据本次实际运行的 JR 发行版本。

## Why

项目声明 `runtime: 0.3.0`，同版 JR 却报告自己为 0.1.0。临时定版的独立制品也一样。
[双版本与无关依赖对照](../../docs/records/investigations/261227-trace-runtime-and-attachment-failures.md#谁提供运行中的-jr-版本)还表明，锁中未选依赖的版本冲突会阻断点名调用。

## Outcome

源码和独立制品能报告自己的 JR 版本。匹配或省略要求的项目可用，真正冲突的实现不会加载，无关条目的兼容要求不阻断调用。

## Scope

### Intended Change

复用宿主项目版本和制品已有的根描述。区分读取精确要求、检查要求和加载实现。不引入范围选版或全局切换。

### Resulting Impacts

核对源码、独立入口、命令挂载、发行锁、托管服务和直接使用 Node 库的边界，保留结构和来源检查。说明曾为绕过误判填写 0.1.0 的项目如何复验。

## Success Criteria

- 同一源码构建两版并移出作者目录，分别核对 `global-jr check`、`deps`、`show` 和实际调用。两版各自接受本版要求与省略要求，不能只换一个常量。
- 点名可用入口时未选冲突不阻塞；选中冲突的使用方或提供方时，在模块副作用发生前指出要求、实际版本和来源。损坏的锁仍被拒绝。
- 老的精确要求不自动改写；不把当前目录项目版本或独立库版本当成 JR 版本。

## Affected Owners

[Launcher](../../plugins/launcher/check.ts)、[制品描述](../../plugins/declarations/artifact.ts)、[Sources](../../plugins/sources/release.ts)、[作用域解析](../../plugins/declarations/resolution.ts)、
[清单契约](../../docs/composition/manifest.md)和[发行集成测试](../../tests/distribution/release.integration.ts)。
