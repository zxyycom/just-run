# Proposal

让插件在不同宿主中使用明确的启动入口和构建能力。

## Why

管理动作推算仓库启动文件，安装与构建、项目加载互相引用，设置发现与取值的边界不清。

## Outcome

独立宿主能选用管理、安装和设置能力，按需加载实际需要的实现。

## Scope

### Intended Change

让组合方提供宿主信息和作者构建行为；区分项目读取与安装写入、设置解析与管理发现。

### Resulting Impacts

同步依赖声明、公开入口与随版资源，保留无 CLI 设置发现、全局取值和现有目录安装行为。

## Success Criteria

宿主无需按仓库布局摆放；安装作者项目、命令发现、独立设置消费与动态取值通过。

## Affected Owners

Manager、Install、Project、Settings、Declarations 及宿主与消费测试。
