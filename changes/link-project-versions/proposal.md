# Proposal

项目显式联动版本的实施计划。

## Why

独立插件只依赖随版库，替换相同字面量会误改它的版本。

## Outcome

作者能检查或更新选定来源，并能在不修改源码的情况下试构建。

## Scope

### Intended Change

公开版本动作；构建和制包接收临时版本及适用的精确依赖。

### Resulting Impacts

覆盖引用式清单、独立插件版本及 Settings 同版交付；保留使用方的锁。

## Success Criteria

核对漂移、无关字段、写入失败及临时版本实际进入制品。

## Affected Owners

plugins/build、随版工具动作、发行说明与构建测试。
