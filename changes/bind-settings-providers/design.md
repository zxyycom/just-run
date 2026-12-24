# Design

按[统一设置决策](../../docs/records/decisions/261224-unify-plugin-settings.md)，业务设置只引用已获准的绑定。本草案讨论受信端如何接入提供方、核准使用范围并按需取值。

## Context

现有 [Settings](../../plugins/settings/README.md#声明插件设置) 已按插件标识、来源和字段约束检查设置，凭据字段只检查并返回具名引用。[JR 回调](../../docs/plugins/binding.md#回调参数)能延迟执行并校验双方契约，但[动作结果须为 JSON](../../docs/plugins/runtime.md#管理共享状态)。[离线对照](../../docs/records/issue-drafts/261224-plugin-settings.md#一种引用两种交付方式)仅验证了普通回调与进程内模拟签名器，未验证插件安装、授权或真实上传。

## Goals / Non-Goals

支持内置环境读取和用户显式接入的取值插件。首版用两个可替换的本地实现验收，无需实现系统钥匙串、私有服务客户端或可选回调绑定。Settings 不解释任意脚本，不保管密钥，不接管包安装。

## Decisions

### Intended Change

以下沿用[取值插件示例](../../docs/records/issue-drafts/261224-plugin-settings.md#settings-可以配置哪些插件)。启用方式、绑定文件及授权语法均为提案。

1. **启用实现**：受信装配方把可用实现交给 Settings。`use: keychain` 选择已启用的实现，不从当前目录或请求加载模块，不自动安装。
2. **配置绑定**：用户在 Settings 自己的受信目录中配置 `work-r2`，用 `with: {entry: reports}` 提供静态参数，用 `allow` 限定消费插件、配置名和字段。提供方校验自己的参数，不递归求值。复杂组合留在提供方内部。
3. **核准引用**：仅在业务插件声明的位置解释 `from`。例如 `credentials: {from: work-r2}` 通过形状检查后，执行端还要核实消费方确为 `@just-run/object-store`、配置为 `work`、字段为 `credentials`。身份取自受信装配，不能靠请求自报。

只在实际需要时调用选中的提供方。提供方只接收所需选项和取消信号。显式选择失败不回退，错误只报告安全的来源与阶段。

- **普通值**可复用已有只读动作和[回调校验](../../docs/records/decisions/261216-validate-callbacks-at-use.md)，业务插件校验最终值。
- **凭据**由受信入口持有延迟调用的取钥函数，密钥不作为普通动作结果传递，也不默认跨操作缓存。

### Resulting Impacts

用独立 Node 宿主和受信 CLI 装配同一组模拟实现，检查调用次数、配置切换和取消。对照明文、形状正确但未授权的引用和已获准的绑定；前两者均不得调用提供方或回显输入。另在工作目录放同名实现，确认它不能接管已获准的绑定。用合成标记核对日志、诊断、结果与持久状态。补齐 Settings 的接入示例、失效行为和授权说明；OSS 联验归 `share-object-store-defaults`。

## Risks / Trade-offs

执行提供方代码本身需要信任。授权表约束的是 Settings 交付行为，不是进程沙箱。只提供签名的服务与能提供密钥对的服务契约不同，不能假定互换。

## Open Questions

CLI 如何从已选定、已安装的受信依赖取得进程内导出，并让独立 Node 复用？先比较显式函数表和固定包导出，核对打包后来源、授权及缺包诊断，再确定注册语法和授权记录的位置。
