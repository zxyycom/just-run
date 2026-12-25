# Proposal

本次计划按设置选择已授权的默认动作。

## Why

设置可以返回一个默认值，但需要实际业务输入的发送动作不能在读取设置时执行。

## Outcome

受信调用方可以按插件、配置名和字段选择一个回调，发送时才在全局项目调用对应动作。

## Scope

### Intended Change

提供 Settings 的绑定与调用接口，复用用户提供方权限表。凭据读取和动作调用保持不同用途。

### Resulting Impacts

随版包公开同一接口和类型，调用方与目标动作均校验契约。设置数据不能创建执行权限。

## Success Criteria

配置查询和装配零发送；合成回调一次调用一次执行；核对跨插件、字段及 profile 拒绝、来源隔离、输入输出约束和取消。

## Affected Owners

`plugins/settings`、`src/runtime.ts` 的回包错误分类、`scripts/pack-settings.ts`、`tests/projects`、`tests/integrations` 与设置测试指南。
