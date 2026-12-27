# Proposal

本草案讨论 [#21](https://github.com/zxyycom/just-run/issues/21)：同一终端下的受管 jr 按项目选择本机已安装的 JR。

## Why

[临时试用](../../plugins/install/docs/releases.md#临时试用)选择的是工具依赖，而不是负责解析项目的 JR。
全局默认版变化不应让已锁项目悄悄改用另一个宿主。

## Outcome

在子目录执行同一条命令，项目 A、B 各用锁定的 0.2.0、0.3.0；只有 0.2 范围的 C 选择匹配的本机版本，未指定的 D 跟随默认版。可以只读解释选择，也可绕过坏项目修复安装。
