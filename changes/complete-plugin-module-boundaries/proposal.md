# Proposal

补齐跨插件模块边界的实施计划。

## Why

上次九项目抽查留下 58 处目录外引用、11 条待核实线索。

## Outcome

源码按公开入口消费，交付库可脱离仓库加载和使用类型。

## Scope

### Intended Change

核对模块证据，补全事件、时间、触发器等入口和消费声明，区分工具定位与运行期加载。

### Resulting Impacts

复查依赖锁、声明产物与源码审阅报告。

## Success Criteria

逐项解释待核实线索，检查独立消费和服务调度，记录动态选择的局限。

## Affected Owners

Runtime、Settings、Project、Build、Service、Execution、Events、Time 与 Project Review。
