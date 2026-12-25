# Proposal

根项目直接组合插件。

## Why

项目管理、本地执行和托管位于 just-run 分组，启动策略分散在构建、管理和入口适配中。

## Outcome

JR 由根清单直接组合普通插件。源码启动与独立制品共享选择规则，保持安装版使用契约。

## Scope

### Intended Change

提升 manager、local、service，拆分启动、分派、输入和终端处理。根项目维护自身检查与说明。

### Resulting Impacts

调整导入、源码与安装资源映射、开发锁、选测、夹具、启动指引和责任记录。
独立 YAML 命令复用 CLI 的退出状态和输出处理，避免缺件异常在管道中丢失诊断。

## Success Criteria

无 plugins/just-run 源码分类；两种入口和随版动作均能独立使用。

## Affected Owners

根项目、CLI、Inputs、项目管理、启动、构建、托管和调用方。
