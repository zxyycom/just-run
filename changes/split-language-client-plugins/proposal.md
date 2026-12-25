# Proposal

让两种语言客户端独立交付的实施计划。

## Why

聚合的客户端目录不能分别描述 Python 和 Rust 包。

## Outcome

两个原生包各有 JR 声明，安装用户仍按语言找到包。

## Scope

### Intended Change

按语言拆开源码、原生测试、资源入口和使用说明。

### Resulting Impacts

更新随版映射、源码导航与检查范围。

## Success Criteria

分别验证项目发现、客户端资源与安装版可用性。

## Affected Owners

Python 与 Rust 客户端、发行资源与服务文档。
