# Design

以两组只差一步的操作核对依赖，再用脱离源码的制品验证默认组合。

## Context

[启动器清单](../../plugins/launcher/package.json)声明了 Build、Install 和 Settings，Manager 将它们列为可选同伴依赖。
[Distribution](../../plugins/distribution/jr.yaml)挂载 Build 的命令，增加 `bundle`，通过[本地转导出](../../plugins/distribution/actions.ts)提供部分动作。
完整安装目录的 `plugins/build/jr.yaml` 来自 Distribution，由[资源准备](../../scripts/resources.ts)映射。

## Goals / Non-Goals

保留独立使用的低成本和默认组合的完整性。按[实际使用入口](../../docs/architecture/dependencies.md)判断保留或删减，目录数量和转发代码行数不作为指标。

## Decisions

### Intended Change

1. 对照 Manager 查询与 Launcher 分派。先按生产声明恢复，再移去一项可疑依赖，检查实际解析到的包、受影响的操作和缺项提示。由完整组合提供需要的可选实现。
2. 对照普通 Build 和含 `bundle` 的 Distribution。核对每个转发是否承担动作声明、模块路径定位或资源编译要求。能用现有公开入口直连并保持上述结果时才简化。
3. 对照源码和制品的 `jr`、`global-jr`。用同一宿主配置验证最近项目、全局默认树和本地缺命令的区别。

### Resulting Impacts

- 修正发现的声明缺口和多余前提，复查可选链接的真实目标及锁；把保留理由交给[装配说明](../../docs/architecture/assembly.md)。已有检查足够时直接复跑。
- [工具动作编译](../../scripts/tool-actions.ts)按提供方清单定位模块。移动实现后仍须从公开入口构建，安装版能按原名查询和使用动作。
- 使用临时 HOME、JR_HOME 和独占构建目录，本地发行源仅用于隔离验收。

## Risks / Trade-offs

延迟加载只说明本次未用，不能据此删掉完整组合依赖。若两种入口原已独立，交付可复核的对照与说明即可。保留默认组合，避免把装配工作推回所有调用方。

## Open Questions

无。
