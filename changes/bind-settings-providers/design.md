# Design

按[统一设置决策](../../docs/records/decisions/261224-unify-plugin-settings.md)，业务设置只引用已获准的绑定。受信端接入提供方、核准使用范围并按需取值。

## Context

现有 [Settings](../../plugins/settings/README.md#声明插件设置) 已按插件标识、来源和字段约束检查设置，凭据字段只检查并返回具名引用。[JR 回调](../../docs/plugins/binding.md#回调参数)能延迟执行并校验双方契约，但[动作结果须为 JSON](../../docs/plugins/runtime.md#管理共享状态)。[离线对照](../../docs/records/issue-drafts/261224-plugin-settings.md#一种引用两种交付方式)仅验证了普通回调与进程内模拟签名器，未验证插件安装、授权或真实上传。

## Goals / Non-Goals

支持内置环境读取和用户显式接入的取值插件。首版用两个可替换的本地实现验收，无需实现系统钥匙串、私有服务客户端或可选回调绑定。Settings 不解释任意脚本，不保管密钥，不接管包安装。

## Decisions

### Intended Change

[受信绑定](../../plugins/settings/providers.md)只来自用户设置根下的 `.providers.yaml`。文件名前导点与合法插件名分隔。装配方将可用实现交给 Settings；`use` 只选已注册的名称，`with` 传静态参数，`allow` 限定插件、配置名和字段。受信身份来自调用端，不能用请求自报值。

内置 `env` 供命令和 Node 使用；Node 可另注册函数。实现校验参数、接收取消信号。普通值在显式值胜出时跳过读取，否则由调用端按业务约束校验；凭据由受信入口缓存本批取值操作。失败不切换身份，诊断不输出绑定内容或原始异常。

### Resulting Impacts

在独立 Node 验证提供方切换、授权、取消以及错误诊断。在 OSS 命令和默认客户端通过同一环境绑定验收，核对切换前后的实际签名身份，避免把本机命中误当成取值。

## Risks / Trade-offs

执行提供方代码本身需要信任。授权表约束的是 Settings 交付行为，不是进程沙箱。只提供签名的服务与能提供密钥对的服务契约不同，不能假定互换。

## Open Questions

无。自动查找和安装外部实现不属于本次授权模型。

## Implementation Observations

Linux x86_64，Node 26.8.2、Bun 1.4.4。合并工作区运行 `bun run gate --all` 通过 11/11。

- 复核修复受信根路径、授权与取消时的诊断保护。提供方定向测试对照显式值胜出零调用、同批复用、替换、未授权和错误结果；查看设置不取钥。
- 从构建目录复制 `index.mjs` 到隔离目录，按[提供方说明](../../plugins/settings/providers.md)运行两个示例。独立 OSS CLI 和 Node 用同一绑定，切换两组模拟输入后，两者的签名身份同步变化。未接入真实凭据系统。
