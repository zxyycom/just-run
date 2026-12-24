# Design

将存储参数和惰性取钥交给共享的默认入口，命令负责输入输出，业务核心仍能完整地按参数调用。

## Context

现有 [CLI](../../plugins/object-store/actions.ts) 从配置文件或环境选择目标和路径，[凭据仍来自执行环境](../../plugins/object-store/README.md#选择存储配置)。[`storageProfile`](../../plugins/object-store/settings.ts) 输出环境字段，[Node 客户端](../../plugins/object-store/access.ts) 接受领域参数。CLI 支持整批，客户端一次处理一件。[讨论中的转换实验](../../docs/records/issue-drafts/261224-plugin-settings.md#oss-的调用层次)验证了字段转换，示例中的 `openObjectStore` 不是现有导出。

## Goals / Non-Goals

可先独立验证参数转换。默认入口的端到端验收需要 [Settings 的普通设置](../../plugins/settings/README.md)和 `bind-settings-providers` 的受信取值能力。无需新增可选回调语法或拆分 npm 包。托管服务仍使用执行端身份，下载和大文件限额各自验收。

## Decisions

### Intended Change

1. 保留 `createObjectStore(options)`。目标和凭据均显式提供时，不读用户设置、不加载 CLI；凭据省略时保留原环境规则。拟新增 `openObjectStore(profile?)`。启用新设置后，默认选择由 Settings 决定，调用方不硬编码 `default`。
2. OSS 默认参数模块选定一整套账户、桶、前缀、授权域、本机路径和取钥绑定，转换并校验。命令复用选择规则和[底层批处理](../../plugins/object-store/local.ts)，不能循环调用单件 Node 接口代替整批校验。显式 `--env` 独立，继续和 `--profile` 互斥。
3. 仅在未启用新设置时沿用[现有配置文件](../../plugins/object-store/README.md#选择存储配置)。启用后，选中的配置缺失或无效就报错。不自动搬迁、写回或混拼两套来源。当前目录不能指定取钥实现或把用户凭据转给另一目标。
4. 在本批首次真正需要联网或签名时取得凭据。同批并发共用一次取钥，传递取消，选定的绑定失败不改用环境身份。原有 JR 动作只认执行端绑定。若回执取回已交付，默认入口也要覆盖该方法。

### Resulting Impacts

- 在两个隔离目录用不同同名原件验证根目录语义。换目标或授权域时不能命中原确认；切换取钥实现时用新文件或签名操作观察调用，不能用缓存命中代替凭据验收。
- 对照重复位置、末件非法和授权失败。整批被拒时上传次数为零；成功时保留回执顺序。密钥不进输出，签名链接只交给[受信的出链调用方](../../docs/records/decisions/261222-keep-r2-access-at-delivery.md)，不写入回执、诊断或日志。
- 核对[独立构建](../../plugins/object-store/build.ts)、安装包和用户项目三种入口。默认入口带齐所需实现，全参数入口无需安装 CLI。按[对象存储联验](../../docs/testing/integrations.md#私有-r2-对象存储)在作者目录之外复跑并更新插件 README 和接入说明。

## Risks / Trade-offs

环境字段和领域字段之间若有两次默认填充，可能悄悄切换路径。按操作要求校验，不能为查看帮助或只读取回强制打开写客户端。若改变 CLI 取得凭据的现行约定，落地前核对[受信端决策](../../docs/records/decisions/261222-keep-r2-access-at-delivery.md)及其演进。

## Open Questions

新旧设置并存时，用什么显式标记启用新来源，如何退回旧来源？默认入口是否需要独立导出才能让全参数使用方完全避开 Settings 的装载？以干净消费项目的打包和模块加载结果判断。
