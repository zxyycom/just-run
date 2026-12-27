# Proposal

本草案讨论 [#22](https://github.com/zxyycom/just-run/issues/22)：在不打断当前命令的前提下预览、准备、切换和回退全局 JR。

## Why

[更换发行源](../../plugins/install/docs/releases.md#更换发行源)可能需要先撤销旧绑定。下一步创建新绑定或命令链接失败时，单次操作的恢复无法覆盖整个切换。

## Outcome

使用者能在不执行业务代码的情况下判断已知影响，确认后切换默认 JR；准备失败不破坏旧命令，切换失败可恢复，成功后也能主动回退。
