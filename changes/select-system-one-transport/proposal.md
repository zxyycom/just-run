# Proposal

本次计划让 System One 单次命令使用可替换的默认通道。

## Why

JR 动作允许显式选择 via，单次命令却直接加载 Magpie 并以它解释账户和刷新。

## Outcome

只修改受信设置即可切换发送实现，普通查询和检查不需要后端，刷新可独立配置。

## Scope

### Intended Change

改造单次入口、设置声明、帮助、交付依赖和验证。显式 JR 动作沿用调用方提供的通道。

### Resulting Impacts

移除主包对特定网关的依赖；使用该网关的具体示例自行声明依赖。收敛账户约束及刷新结果说明，验证未装网关的离线消费。

## Success Criteria

两种合成后端可独立发送，查询、检查及 Schema 零发送，刷新与发送分离。验证显式 via、统计和移位交付。

## Affected Owners

plugins/system-one、开发与测试指南、System One 消费联验。
