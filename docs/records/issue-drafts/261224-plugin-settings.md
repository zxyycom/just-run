# JR Settings 怎样统一取值方式，又让各插件的配置互不影响？

状态：已收束 · 更新：2026-12-24

## 起因

维护者希望项目 A 的上传命令和项目 B 的 Node 客户端共用存储配置。今天用系统钥匙串，明天换成自己的程序，只改一处，甚至不用 JR 或 Object Store 作者知道这个实现。

已采用[统一设置](../decisions/261224-unify-plugin-settings.md)和[按字段共用](../decisions/261224-share-settings-by-field.md)。当前用法见 [JR Settings](../../../plugins/settings/README.md) 和[受信提供方](../../../plugins/settings/docs/providers.md)。

## 思路怎么变了

- **从文件到插件身份**：早期在两个隔离项目把同一 OSS 插件挂成 `object` 和 `storage`，两个入口都能读同一用户偏好，却需要各自的工作目录。于是用稳定标识而非挂载名分隔设置，命名配置只读选中的那份。
- **从合并到按字段共用**：媒体插件需要的是 Python 路径，不必知道它来自文件还是环境变量。撤销图片插件的专属路径后，它恢复使用视频插件一直在用的解释器。自动共享所有同名字段却会混淆不同含义的 `quality`，所以字段默认自用，逐项声明共用。
- **从完整校验到分层填写**：若用户层已有格式，当前目录只需填质量。模板把 80 写成生效行会固定旧默认值。采用[同一份声明派生文件提示和最终校验](../decisions/261224-derive-settings-files-from-one-schema.md)，只提示默认值，完整检查放在合并后。
- **从存储密钥到引用授权**：早期对照中，Schema 的 `writeOnly` 标记阻止不了原值被序列化。改成 `credentials: {from: work-r2}` 能拒绝明文，但引用合法不等于已获授权。实际取值交给[受信执行端](../decisions/261222-keep-r2-access-at-delivery.md)。

## 结论与去向

### 哪些插件能被 Settings 找到

设置属于插件。维护者确认只导出动作的插件也应能管理设置，命令挂载名只是查询入口。采用[按插件声明发现设置](../decisions/261224-discover-settings-by-plugin.md)，现有命令仍按挂载名查询。

### 谁可以提供凭据

采用受信装配：用户在自己的绑定里选择实现、传入静态参数，限定消费插件、配置名和字段。业务设置只选绑定，例如 `work-r2`。安装普通插件或在当前目录放同名模块不能授予取值权限。维护者接受低频自定义场景需要额外接入步骤，前提是能实际使用。随版命令支持环境取值；自有程序可由[受信 Node 宿主注册](../../../plugins/extensions/object-store/docs/integration.md#自定义凭据来源)。

### 一种引用，两种交付方式

早期离线对照中，[只读回调](../../../plugins/runtime/docs/assembly.md#纯代码装配与释放)在显式质量 75 时没有调用，省略时调用一次得到 90，120 被拒。普通值可由回调返回并按业务约束校验。凭据不能作为普通动作结果交接，因此模拟签名器在受信进程中保留取钥函数，使用时才调用。

### OSS 的调用层次

默认 CLI 与[默认 Node 客户端](../../../plugins/extensions/object-store/docs/integration.md#默认-node-入口)使用同一份 Settings。配置缺失或无效即报错，避免查询结果和实际上传目标不一致。显式 `--env` 和 JR 动作使用执行端环境；[全参数客户端](../../../plugins/extensions/object-store/access.ts)由调用方指定目标和策略。用法见[选择存储配置](../../../plugins/extensions/object-store/README.md#选择存储配置)。

[批量入口](../../../plugins/extensions/object-store/actions.ts)在同批首次联网或签名时才取钥。全批命中确认时，准备或复查可以不取钥；出链和取回仍需凭据。当前凭据提供方接口交接密钥对，单独的签名服务不是该接口的实现。

### 部署限额由谁裁定

早期对照中，同一文件重复引用 33 次，CLI 在[原件检查](../../../plugins/extensions/object-store/originals.ts)拒绝，JR 动作先被[静态声明](../../../plugins/extensions/object-store/jr.yaml)拒绝。静态声明看不到部署方的实际限额，调高后仍会误拒。为支持[部署调额 #13](https://github.com/zxyycom/just-run/issues/13)，静态声明校验固定形状，插件执行端按受信策略统一核对原件和[回执](../../../plugins/extensions/object-store/references.ts)。

### Change 分工

已交付项可按 Change 名称查 Git 历史中的实施与验收；当前契约以各领域文档为准：

- `resolve-plugin-settings`、`discover-settings-by-plugin`、`resolve-shared-settings` 负责声明、发现和共用。`use-media-settings` 用解释器与质量偏好核对实际效果。
- `bind-settings-providers`、`share-object-store-defaults` 负责受信取值及 OSS 默认入口。`package-settings-for-node` 让各插件依赖[随版 Node 包](../decisions/261224-deliver-settings-as-node-package.md)。
- `configure-object-store-limits` 交付[部署限额和链接时长](../../../plugins/extensions/object-store/README.md#配置限额和链接时长)，验收见[大批次联验](../../testing/integrations.md#私有-r2-对象存储)和[链接时长取舍](261224-object-link-ttl.md)。
- `fetch-object-from-receipt` 沿用现有配置和授权边界[凭单件回执取回文件](261224-object-retrieval.md)。

`defer-optional-plugin-bindings` 单独处理[缺少可选回调包时仍能使用其他分支](261224-optional-plugin-bindings.md)的问题，与是否使用 Settings 分开。
