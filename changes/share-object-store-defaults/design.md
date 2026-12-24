# Design

将存储参数和惰性取钥交给共享的默认入口，命令负责输入输出，业务核心仍能完整地按参数调用。

## Context

两套默认配置会让设置查询和真正执行选中不同目标。CLI 支持整批，[Node 客户端](../../plugins/object-store/access.ts)接受领域参数、一次处理一件。两者都要保留按需取钥。

## Goals / Non-Goals

可先独立验证参数转换。默认入口的端到端验收需要 [Settings 的普通设置](../../plugins/settings/README.md)和 `bind-settings-providers` 的受信取值能力。无需新增可选回调语法或拆分 npm 包。托管服务仍使用执行端身份，下载和大文件限额各自验收。

## Decisions

### Intended Change

1. 保留 `createObjectStore(options)`。目标和凭据均显式提供时，不读用户设置、不加载 CLI；凭据省略时保留原环境规则。另导出 `openObjectStore(profile?)`，与 CLI 使用同一份 Settings 声明，省略配置名时读取未命名设置。
2. OSS 默认参数模块选定一整套账户、桶、前缀、授权域、本机路径和取钥绑定，转换并校验。命令复用选择规则和[底层批处理](../../plugins/object-store/local.ts)，不能循环调用单件 Node 接口代替整批校验。显式 `--env` 独立，继续和 `--profile` 互斥。
3. 默认入口只读 JR Settings，选中的配置缺失或无效就报错。用一个受信设置层选定完整目标和凭据引用；当前目录不能指定取钥实现或改写目标。代码迁移不读取或改写用户的旧文件。
4. 在本批首次真正需要联网或签名时取得凭据。同批并发共用一次取钥，传递取消，选定的绑定失败不改用环境身份。原有 JR 动作只认执行端绑定。

### Resulting Impacts

- 在两个隔离目录用不同同名原件验证根目录语义。换目标或授权域时不能命中原确认；切换取钥实现时用新文件或签名操作观察调用，不能用缓存命中代替凭据验收。
- 对照重复位置、末件非法和授权失败。整批被拒时上传次数为零；成功时保留回执顺序。密钥不进输出，签名链接只交给[受信的出链调用方](../../docs/records/decisions/261222-keep-r2-access-at-delivery.md)，不写入回执、诊断或日志。
- 核对[独立构建](../../plugins/object-store/build.ts)、安装包和用户项目三种入口。默认入口带齐所需实现，全参数入口无需安装 CLI。按[对象存储联验](../../docs/testing/integrations.md#私有-r2-对象存储)在作者目录之外复跑并更新插件 README 和接入说明。

## Risks / Trade-offs

使用旧配置的用户须在 Settings 重新指定目标和授权。由用户核对后启用，避免自动转换时把凭据交给预期之外的目标。托管动作和签名交付沿用[受信端决策](../../docs/records/decisions/261222-keep-r2-access-at-delivery.md)。

## Open Questions

无。用独立的 `defaults.mjs` 交付默认客户端，`access.mjs` 保持全参数路径。

## Implementation Observations

Linux x86_64、Node 26.8.2、Bun 1.4.4，使用隔离目录和模拟上游，未访问真实 R2 或用户配置。

- 移除了 JSON 读取、标记探测和旧 Node 导出。复核并修正命名配置报错提示，受信目录读取失败时不输出原路径。选择依据见[配置取舍](../../docs/records/issue-drafts/261224-plugin-settings.md#oss-的调用层次)。
- `node --test tests/integrations/object-store*.test.ts` 通过 19 项，`node tests/integrations/object-store-cli.integration.ts` 通过 8 项，`bun run gate --all` 通过 11/11。覆盖默认与命名配置、错误时不回退、同批取值、显式环境、托管动作和全参数客户端。
- 用 pnpm 11.9.0 离线安装插件包，移走作者目录，清空 PATH 后运行独立命令和改挂的 `storage`。即使旧目录有不同目标，两个工作目录的同名原件仍分别读到 5 和 17 字节。临时移走模拟环境中的 Settings 文件后，旧文件不能充当默认配置。
- 对照[自定义凭据示例](../../plugins/object-store/integration.md#自定义凭据来源)：打开客户端、模拟上传、本机命中、签名后的累计取值次数分别为 0、1、1、2。未注册实现不能出链。包内默认、独立默认和显式客户端返回相同对象引用，原名与别名命令均命中本地确认。
