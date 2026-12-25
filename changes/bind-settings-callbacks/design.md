# Design

按设置选择已授权的默认动作。

## Context

[受信提供方](../../plugins/settings/providers.md)已有具名绑定授权；[回调契约](../../docs/plugins/binding.md#回调参数)要求实际使用才校验实参并执行。

## Goals / Non-Goals

提供 Settings 的绑定与调用接口，复用用户提供方权限表。凭据读取和动作调用保持不同用途。

## Decisions

### Intended Change

由受信入口给出消费身份和字段，设置值只选择具名绑定。装配阶段读取允许列表及公开目标名；调用阶段才加载全局项目、校验和调用，传递取消信号并收尾。

### Resulting Impacts

随版包公开同一接口和类型，调用方与目标动作均校验契约。设置数据不能创建执行权限。

## Risks / Trade-offs

避免把业务 JSON 当 JR 请求再次展开。未授权、绑定损坏或目标错误时明确失败，不自动换用其他动作。

## Open Questions

无。

## Implementation Observations

- 装配只核对绑定，实际执行走全局项目的本地动作。由运行时区分回包契约失败与业务异常，避免替换目标实现；待核对状态优先。错误诊断保留阶段，不传递原始数据。
- Linux x86_64、Node 26.8.2：`node --test tests/projects/settings-callbacks.test.ts plugins/system-one/test/default-callback.test.ts` 通过。核对跨身份拒绝、取消、双向契约、嵌套实参、目标失败和待核对状态；查看和装配没有发送。
- `node --test tests/integrations/settings-package.test.ts` 的隔离使用方通过包名取得类型和回调，合成动作将 21 变为 42。`bun run gate --all --plugin system-one --plugin magpie` 通过 14/14。未操作真实服务。
