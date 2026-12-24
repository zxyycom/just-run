# Proposal

本计划让插件作者只维护一份设置声明，用户通过 JR Settings 找到配置、按提示填写，并核对最终生效的值和来源。

## Why

[Object Store](../../plugins/object-store/README.md#选择存储配置) 已有用户目录和命名配置，[Image Kit](../../plugins/image-kit/README.md) 有自己的预设与硬限制。用户只想改一项时，不应该先查文件放在哪、哪些值必填、哪个入口会读它。作者也不应为每个插件另写模板、编辑器提示、命令和配置读取逻辑。

## Outcome

用户从已挂载的命令名找到插件，生成带本地 Schema 的配置文件，离线只改一项即可检查、使用和撤销。CLI 和独立 Node 调用在相同上下文中得到相同的值和来源。插件改名挂载不丢设置，不同作者的同名插件互不干扰。

## Scope

### Intended Change

由 [JR Settings](../../plugins/settings/README.md) 统一提供八个管理命令和独立 Node 入口，负责普通设置的分层读写与命名配置。按[同一份声明](../../docs/records/decisions/261224-derive-settings-files-from-one-schema.md)生成字段提示、模板和单层文件 Schema。

### Resulting Impacts

插件交付物须保留与版本匹配的公开声明，供 CLI 查询和 Node 使用。此处只处理凭据引用的形状和安全展示。取值与授权由 `bind-settings-providers` 验收，OSS 新旧配置兼容由 `share-object-store-defaults` 验收。无需先迁移现有插件或实现桌面表单。

## Success Criteria

- **发现与复用**：合成图片插件和报表插件分别声明质量和语言。第二个插件无需改 Settings 或实现配置命令，就能被 `list` 找到并使用同一套管理入口。另一项目改挂命令后，仍定位到正确提供方、版本和原设置。
- **初始化与导出**：`init` 生成的模板不改变生效值，本地 Schema 与同版本、同层的 `schema` 输出等价。断网能看到字段说明和范围。重复初始化、取消编辑或保存非法值不破坏原文件。
- **修改与撤销**：质量默认 80，`set` 在用户层设 90，`edit` 在当前目录设 75。`get` 和 `explain` 分别给出 75 和目录来源。离开目录恢复 90，删除用户覆盖后恢复 80。显式参数只影响一次。对照无 CLI 的 Node 结果。
- **分层检查**：另一个用例要求最终配置有 `format`。目录只填质量时，单层 `check` 通过；其他层均未给格式时完整检查失败，补齐后通过。字段错拼、质量 101 和禁止当前层修改的字段均指向对应位置。
- **隔离与保密**：损坏一个插件的设置不影响另一同名插件。只读命令不创建文件，写入不改其他层。无凭据可完成管理操作，提供方调用零次，不执行普通数据中的动作，不在输出、模板或错误中泄露测试标记。

## Affected Owners

- Settings 插件负责字段声明、分层解析、文件读写和命令；[JR 根清单](../../jr.yaml)组合入口，[公开入口查询](../../src/discovery.ts)定位所选版本。清单展开与交付保留字段声明，不能在加载时执行用户代码。
- 插件作者通过[项目清单](../../docs/projects/manifest.md)找到声明约定；使用者从[插件目录](../../plugins/README.md)进入操作说明。随版文档由[资源准备](../../scripts/resources.ts)收录。
- [项目测试](../../docs/testing/projects.md)覆盖接口与打包场景，[门禁](../../scripts/gate.ts)负责变更选测。凭据提供方与 OSS 仍由各自 Change 验收。
