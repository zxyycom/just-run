# Design

JR Settings 从同一份插件声明派生单层填写提示和完整校验，CLI 与独立 Node 入口共用解析结果。

## Context

[设置讨论稿](../../docs/records/issue-drafts/261224-plugin-settings.md#从命令行开始填写配置)中的反例是：用户层已有格式，目录层只改质量。要求每层都填写完整配置，会让一层的副本遮住另一层后续的变化。

## Goals / Non-Goals

本次交付普通设置、命名配置和统一的管理命令。插件作者只声明业务字段。独立 Node 调用不加载 CLI；直接接收完整参数的业务函数仍可独立运行。取钥授权和 OSS 默认入口分别由 `bind-settings-providers`、`share-object-store-defaults` 验收。

## Decisions

### Intended Change

1. **声明归提供方。** [清单](../../src/manifest.ts)记录提供方、版本和声明的相对路径基准。[挂载](../../plugins/cli/mounts.ts)只在改挂整个入口时沿用提供方的设置，在命令树内嵌入一个子命令不改变根的归属。用户按挂载名操作，存储按 `settings.id` 隔离。
2. **按来源解析。** [Settings](../../plugins/settings/README.md) 负责按字段过滤、逐层覆盖并记录最终来源。合并时递归处理对象，整体替换数组与标量。撤销只删除目标层覆盖，下次从原始来源重新计算。
3. **分开校验。** 按[单一声明决策](../../docs/records/decisions/261224-derive-settings-files-from-one-schema.md)，保留本层能独立判断的类型、范围和引用形状，将需要跨层补齐的约束交给合并后的[完整校验](../../plugins/settings/schema.ts)。模板只注释默认值与示例。

### Resulting Impacts

- **发行**：从插件包实际包含的文件校验声明。构建时将结构化命令的提供方声明写进公开描述，脚本读发行清单。独立 Node 入口另作随版资源。
- **读写**：`--project` 只选择命令环境，目录层取调用目录。显式配置名缺失或无效时报错。初始化保护两个新文件；保存前检查目标层及原文，取消、非法输入和写入冲突都保留原文件。
- **权限**：设置正文只作数据。凭据只检查引用，硬限制与授权仍归受信执行端。详见[统一设置决策](../../docs/records/decisions/261224-unify-plugin-settings.md)。

## Risks / Trade-offs

本地 Schema 用于编辑器提示。升级后要导出当前版本的 `schema` 再核对，运行时始终使用提供方声明。目录隔离只防误读误写，不限制同一账号下的其他代码。

## Open Questions

是否需要自动提示编辑器副本落后，待升级反馈。Windows 路径与编辑器行为尚未实测。

## Implementation Observations

- **定位**：挂载入口显式传递设置来源。对同一合成插件分别挂载 1 次、6 次构建，外置 Schema 读取次数由 1、6 降为 1、1。逐个读取制品中的公开描述，各入口保留默认质量 80；内嵌子命令不改变外层设置归属。
- **边界**：首版只管理 UTF-8 YAML。全局、系统用户和当前目录分根，检测目录链接与全局和用户根重叠。单层提示展开本地非递归定义引用；可合并对象的必填与跨字段约束由最终校验处理，整体替换的数组元素仍按完整规则校验。
- **隔离联验**：Linux x64、Node 26.8.2、Bun 1.4.4、pnpm 11.9.0。用独立 HOME、两个 JR_HOME、两个工作目录和合成图片、报表命令复验。质量从 80 到用户 90、模拟编辑器设目录 75，换目录恢复 90、撤销用户覆盖恢复 80；图片设置损坏时仍可检查报表。凭据仅返回引用，拒绝明文且无输入回显。
- **制品**：`bun run build <临时目录>` 后用产物 `pack` 和 `add`，移走作者目录，另一项目从 `image` 改挂到 `picture`，仍识别 `@demo/image@1.0.0`。单独复制 Node 入口与 CLI 的值和来源相同。生成的 Schema 与 `schema` 输出一致。对初始化文件使用禁止联网的 YAML Language Server 2.0.0，能补全质量字段及中文说明，90 无诊断，101 报出越界行；未操作 GUI。
- **交付检查**：凭据默认值或示例位于字段、本地引用或根级 `allOf`、`then` 分支时，插件包、直接构建与改挂构建均拒绝交付，诊断不含合成标记。合成插件经隔离目录本地 `publish`、`install`、`use` 后，移走作者和发行源仍可按版本查询、修改。未发布到外部。
- **写入和诊断**：组合质量字段原值 88，`set` 和模拟 `edit` 改 101 均失败且原值未变。相对 `JR_HOME` 由调用目录解析，进程换目录仍得到全局值 88。无类型 `oneOf` 数值双匹配被拒，单匹配通过；成功命令不再打印编译器警告，误传以连字符开头的设置值也不回显。
- **测试取舍**：选项和分派复用真实根命令树，独立 CLI 进程由 17 次减至 3 次，保留成功输出、编辑器环境和凭据错误三项进程边界检查。独立制品测试保留，以验证源码入口无法证明的脱离作者目录运行。
- **最终检查**：`node --test tests/projects/settings-*.test.ts tests/distribution/settings.test.ts` 24/24，`node --test tests/projects/{mounts,command-tree}.test.ts` 23/23，`bun run gate --all` 11/11（含类型、文档与九个测试领域）。`node tests/distribution/build.integration.ts`、`node tests/distribution/bootstrap.integration.ts <临时构建目录>`、`node tests/projects/capabilities.integration.ts count transform package` 通过。
- **交接**：一份声明派生设置文件的决策已核对落地。统一取值决策还涉及受信提供方，保持未对齐；本次不获取凭据、不迁移 OSS，不改变原业务入口。
