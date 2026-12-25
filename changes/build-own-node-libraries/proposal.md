# Proposal

让官方包使用公开构建能力的实施计划。

## Why

Runtime 与 Settings 各自生成入口、编译代码及声明，Metrics 也另有制包命令。

## Outcome

JR 用普通项目也可调用的实现交付自己的库。

## Scope

### Intended Change

让 Runtime、Settings、Metrics 共用构建插件的模块交付实现，项目只维护自身配置和验收。

### Resulting Impacts

保留随版目录、版本、示例、运行依赖和纯运行时约束；更新选测、独立测试与相关操作说明。

## Success Criteria

消费项目不用作者源码即可导入 Runtime、Settings 和 Metrics；运行时主入口不带 CLI 或 YAML。

## Affected Owners

构建脚本、资源清单、三个库及其消费测试。
