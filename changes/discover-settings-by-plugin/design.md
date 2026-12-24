# Design

从选定环境取得插件的设置声明，命令名作为定位同一提供方的另一种方式。

## Context

[清单读取器](../../src/manifest.ts)已经独立读取顶层 `settings`。[Settings 发现逻辑](../../plugins/settings/discovery.ts)在调整前只查 CLI。[全局发现](../../src/discovery.ts)在只有依赖的环境中也只枚举命令，简单增加动作查询仍会遗漏插件。

## Goals / Non-Goals

统一列表、按名读写、Schema、模板和共用字段的发现范围。沿用现有设置目录、字段合并和凭据授权。Node 包的交付单独处理。

## Decisions

### Intended Change

- 按[插件发现决策](../../docs/records/decisions/261224-discover-settings-by-plugin.md)读取实际选中版本的声明。从当前项目及其直接绑定的插件开始，保留经公开入口转导的原提供方。沿用项目与全局环境选择，不扫描安装目录。
- 以 `settings.id` 作为管理命令的目标，列表同时给出版本和可用挂载名。沿用[已有归属规则](../../tests/projects/settings-discovery.test.ts)：改挂整条命令保留来源，嵌入子命令不改变外层声明。
- 同一声明只参与一次共用字段校验。不同来源或版本发生歧义时给出可区分的候选，不自动选第一项。点查只读取定位目标所需的声明，不打开无关 Schema。

### Resulting Impacts

- 在项目和全局环境中，给只导出动作的插件设置共用 Python，再写入和撤销专属覆盖。对照管理命令与插件实际读值。分别增加两条命令、改挂、移除命令，确认始终只有一份设置。
- 对照源码、插件包和 JR 发行依赖的选版结果，保留独立制品内联声明的查询。覆盖两个来源共用标识、挂载名冲突、错误目标不写入、查询不加载业务代码或取钥。
- 同步管理命令帮助、插件手册和列表结果的消费方，明确插件标识、版本、挂载名的用途。

## Risks / Trade-offs

用标识直接去重可能掩盖不兼容的声明；按每条入口分别处理又会重复计算。需区分声明来源与设置存放标识。

## Open Questions

旧制品未提供的来源标识不能靠同名或相同内容推断。需要跨独立制品去重时重新构建。

## Implementation Observations

调整前，仅动作插件不出现在列表，连续导出两条命令会列出两次。调整后，在 Linux x86_64、Node 26.8.2 上验证[项目发现](../../tests/projects/settings-discovery.test.ts)、[管理命令](../../tests/projects/settings-cli.test.ts)和[真实发行锁](../../tests/distribution/settings.test.ts)：动作与改挂制品可以按稳定标识点查；同源双制品只列一次，不同来源共用同一标识时拒绝写入。普通外置 Schema 按需读取；清单自身的文件指针仍按 DSL 展开规则处理。
