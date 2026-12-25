# Design

让 System One 单次命令使用可替换的默认通道。

## Context

[System One](../../plugins/system-one/README.md) 的 JR 动作以 via 交付生成的请求，单次文件只作数据。

## Goals / Non-Goals

改造单次入口、设置声明、帮助、交付依赖和验证。显式 JR 动作沿用调用方提供的通道。

## Decisions

### Intended Change

由 Settings 的 via 和 refresh 分别选择受信回调。实际发送交给已有业务函数，统计记录真实通道。普通检查只验通用字段，额外账户约束由发送后端负责。

### Resulting Impacts

移除主包对特定网关的依赖；使用该网关的具体示例自行声明依赖。收敛账户约束及刷新结果说明，验证未装网关的离线消费。

## Risks / Trade-offs

发送可能计费。所有验证只用隔离目录中的合成实现或离线替身；单次文件不能指定执行目标。

## Open Questions

无。

## Implementation Observations

- 主包只保留可选的 Metrics。review 示例仍直接声明 Magpie。单次文件只接收数据，受信设置的发送与刷新分别授权；显式 JR 动作仍用请求传入的通道。
- Linux x86_64、Node 26.8.2、Bun 1.4.4、pnpm 11.9.0：`bun run gate --all --plugin system-one --plugin magpie` 通过 14/14。通过构建动作生成独立 System One，运行 `system-one.mjs examples/single.yaml` 返回 `mode: check`。
- `bun run build <构建目录>` 后执行 `node plugins/system-one/test/consumer.integration.ts <构建目录>`。移开作者项目并离线安装，确认现场没有 Magpie 和 Metrics，显式动作与设置请求选中的合成通道都返回预期答案。未执行真实发送、跨机安装或 Windows 验证。
