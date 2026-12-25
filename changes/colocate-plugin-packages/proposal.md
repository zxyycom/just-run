# Proposal

统一三项能力的源码和包入口的实施计划。

## Why

Runtime、Metrics 单列在 packages 中，Settings 的清单与实际实现分开维护。

## Outcome

Runtime、Settings 和 Metrics 各有一个插件目录；应用仍可在仓库外使用原有包接口。

## Scope

### Intended Change

迁移源码、消费方、版本引用及开发安装配置。JR 清单按需声明能力，Node 类型和模块由包构建提供。

### Resulting Impacts

根开发入口、开发锁、选测、发布版本、使用文档和示例要跟随源码移动。安装版资源路径由交付脚本映射。

## Success Criteria

既有 Node 包名、安装目录、同版约束及独立入口保持可用。

## Affected Owners

三个插件、scripts、requests/release.yaml、开发指南、包验收和发行验收。
