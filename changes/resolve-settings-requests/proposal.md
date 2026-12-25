# Proposal

本次计划用全局项目按需生成插件设置。

## Why

用户希望让已有插件提供默认参数。整份解析会让只读图片质量的操作也等待解释器探测。

## Outcome

一次调用可以读取全部、单个或多个字段；只执行可能影响结果的受信请求，稳定来源首次需要时取值，实时来源逐次取值。

## Scope

### Intended Change

处理插件专属与共用设置目录中的请求，复用已有声明、来源控制和 JR 的单次组合。保留普通设置文件、同步入口和受信凭据通道。

### Resulting Impacts

管理命令需区分待取值和实际值。随版 Settings 包与独立模块必须能在仓库外使用；同步读取不执行异步请求。

## Success Criteria

慢的无关请求调用零次；同实例连续读取和并发观察 first 与 each 次数；验证覆盖、权限、管理操作零执行、制品移位及静态回归。

## Affected Owners

`plugins/settings`、`scripts/pack-settings.ts`、`scripts/resources.ts`、`tests/projects`、`tests/integrations` 与设置测试指南。
