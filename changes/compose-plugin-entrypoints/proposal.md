# Proposal

让另一位作者能给同一个函数接上自己选择的命令、动作与参数来源。

## Why

[旧版实测](../rebuild-jr-from-independent-plugins/resources/baseline.md)中，命令树接受回调，但安装过整仓依赖才拆开的副本，不能证明独立作者能从零准备命令行。JR 命令还承担动作上下文，两者不应混为一谈。

## Outcome

作者在没有 JR 和 Runtime 的环境中能用笔记函数做出命令行；换成 JR 动作时，不改函数就能使用动作契约和回调。

## Scope

### Intended Change

让作者从 CLI 的公开模块直接调用业务函数。用不同组合核对回调选择、模块可见性、固定输入与偏好、同一清单的不同消费者。

### Resulting Impacts

按实测补足缺失的交付入口、声明、资源和用法。保留 JR 已有的动作上下文、错误和退出码。
普通设置、版本读取、客户端无调度提交与本地附件准备不应因调度策略加载内核；保留动态设置请求及附件上传前的校验。

## Success Criteria

[三条路径](../rebuild-jr-from-independent-plugins/resources/composition-cases.md)输入相同，计数都为 5；回调结果相异。纯命令消费不安装执行环境，错误签名不影响独立的文档审阅，偏好撤销后恢复原值。

## Affected Owners

CLI 维护者负责直接调用和交付说明；项目、设置与示例维护者负责各自调用方的契约和对照。
